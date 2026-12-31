from __future__ import annotations

import io
import logging
import os
import time
import uuid
import zipfile
from urllib.parse import quote

from django.conf import settings
from django.contrib.auth import login, logout
from django.contrib.auth.models import User
from django.core import signing
from django.core.cache import cache
from django.db import transaction
from django.db.models import Count, Max, Sum
from django.http import FileResponse, HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_GET
from rest_framework import status
from rest_framework.decorators import (
    api_view,
    authentication_classes,
    parser_classes,
    permission_classes,
)
from django.core.files.uploadedfile import UploadedFile
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from .models import (
    ALLOWED_EXTENSIONS,
    KIND_DOC,
    KIND_IMAGE,
    KIND_PDF,
    KIND_TEXT,
    Folder,
    StoredFile,
    extension_of,
    kind_for_name,
    mime_for_name,
    sanitize_filename,
)
from .serializers import FolderSerializer, StoredFileSerializer
from .services.docx_builder import html_to_docx
from .services.docx_rich import docx_to_html
from .services.pdf_builder import html_to_pdf, markdown_to_pdf, text_to_pdf
from .services.pdf_to_docx import PdfConvertError, pdf_to_docx
from .services.image_tools import ImageToolError, compress_image, images_to_pdf
from .services.pdf_tools import (
    GhostscriptUnavailable,
    PdfToolError,
    compress_pdf,
    find_ghostscript,
    merge_pdfs,
)
from .storage import BLOB_SALT, get_storage, signed_link

logger = logging.getLogger(__name__)

ALLOWED_EXTENSIONS_LABEL = ", ".join(sorted(ALLOWED_EXTENSIONS))


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _next_position() -> int:
    current = StoredFile.objects.aggregate(value=Max("position"))["value"]
    return 0 if current is None else current + 1


def _new_key(ext: str = "") -> str:
    clean = f".{ext.lower().lstrip('.')}" if ext else ""
    return f"files/{uuid.uuid4().hex}{clean}"


def _unique_name(folder_id: int | None, desired: str) -> str:
    desired = sanitize_filename(desired)
    qs = StoredFile.objects.filter(folder_id=folder_id)
    existing = {n.lower() for n in qs.values_list("name", flat=True)}
    if desired.lower() not in existing:
        return desired
    stem, ext = os.path.splitext(desired)
    index = 2
    while True:
        candidate = f"{stem} ({index}){ext}"
        if candidate.lower() not in existing:
            return candidate
        index += 1


def _resolve_folder(raw) -> Folder | None:
    if raw in (None, "", "root", "0", 0, "all"):
        return None
    try:
        folder_id = int(raw)
    except (TypeError, ValueError) as exc:
        raise ValidationError({"folder": "Invalid folder."}) from exc
    folder = Folder.objects.filter(pk=folder_id).first()
    if folder is None:
        raise ValidationError({"folder": "That folder no longer exists."})
    return folder


def _store_blob(name: str, kind: str, data: bytes, folder: Folder | None, mime_type: str | None = None) -> StoredFile:
    ext = extension_of(name)
    mime = mime_type or mime_for_name(name)
    key = _new_key(ext)
    get_storage().save(key, data, mime)
    try:
        return StoredFile.objects.create(
            folder=folder,
            name=name,
            kind=kind,
            mime_type=mime,
            size=len(data),
            storage_key=key,
            position=_next_position(),
        )
    except Exception:
        try:
            get_storage().delete(key)
        except Exception:  # pragma: no cover - best-effort cleanup
            pass
        raise


def _serialize(file: StoredFile) -> dict:
    return StoredFileSerializer(file).data


def _client_ip(request) -> str:
    forwarded = request.META.get("HTTP_X_FORWARDED_FOR", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.META.get("REMOTE_ADDR", "unknown")


# ---------------------------------------------------------------------------
# Authentication (single owner account)
# ---------------------------------------------------------------------------
@api_view(["GET"])
@permission_classes([AllowAny])
@ensure_csrf_cookie
def auth_me(request):
    return Response(
        {
            "authenticated": bool(request.user and request.user.is_authenticated),
            "username": request.user.username if request.user.is_authenticated else None,
            "storage_backend": settings.STORAGE_BACKEND,
        }
    )


@api_view(["POST"])
@permission_classes([AllowAny])
@authentication_classes([])
@ensure_csrf_cookie
def auth_login(request):
    password = request.data.get("password")
    if not isinstance(password, str) or not password:
        return Response({"detail": "Enter your password."}, status=status.HTTP_400_BAD_REQUEST)

    throttle_key = f"login-failures:{_client_ip(request)}"
    failures = cache.get(throttle_key, 0)
    if failures >= 8:
        return Response(
            {"detail": "Too many attempts. Wait a few minutes and try again."},
            status=status.HTTP_429_TOO_MANY_REQUESTS,
        )

    owner = User.objects.filter(username=settings.OWNER_USERNAME).first()
    if owner is None:
        return Response(
            {
                "detail": "The owner account is not set up yet. Run: python manage.py setup_owner --password \"your-password\""
            },
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    if not owner.is_active or not owner.check_password(password):
        cache.set(throttle_key, failures + 1, timeout=300)
        time.sleep(0.35)
        return Response({"detail": "Incorrect password. Try again."}, status=status.HTTP_401_UNAUTHORIZED)

    cache.delete(throttle_key)
    login(request, owner)
    owner.last_login = timezone.now()
    owner.save(update_fields=["last_login"])
    return Response({"authenticated": True, "username": owner.username})


@api_view(["POST"])
def auth_logout(request):
    logout(request)
    return Response({"ok": True})


# ---------------------------------------------------------------------------
# Signed blob delivery (local private storage)
# ---------------------------------------------------------------------------
@require_GET
@never_cache
def blob_view(request):
    token = request.GET.get("token", "")
    try:
        payload = signing.loads(token, salt=BLOB_SALT, max_age=settings.FILE_LINK_TTL_SECONDS)
    except signing.SignatureExpired:
        return JsonResponse({"detail": "This download link has expired. Request a fresh one."}, status=403)
    except signing.BadSignature:
        return JsonResponse({"detail": "This download link is invalid."}, status=403)

    file = StoredFile.objects.filter(pk=payload.get("f"), storage_key=payload.get("k")).first()
    if file is None:
        return JsonResponse({"detail": "File not found."}, status=404)
    try:
        handle = get_storage().open(file.storage_key)
    except FileNotFoundError:
        return JsonResponse({"detail": "The stored file is missing."}, status=404)

    disposition = payload.get("d") == "attachment"
    response = FileResponse(
        handle,
        content_type=file.mime_type,
        as_attachment=disposition,
        filename=file.name,
    )
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response


# ---------------------------------------------------------------------------
# Folders
# ---------------------------------------------------------------------------
@api_view(["GET", "POST"])
def folder_list_create(request):
    if request.method == "GET":
        folders = Folder.objects.annotate(_file_count=Count("files")).order_by("position", "id")
        return Response(FolderSerializer(folders, many=True).data)

    serializer = FolderSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    position = Folder.objects.aggregate(value=Max("position"))["value"]
    folder = serializer.save(position=0 if position is None else position + 1)
    return Response(FolderSerializer(folder).data, status=status.HTTP_201_CREATED)


@api_view(["PATCH", "DELETE"])
def folder_detail(request, pk: int):
    folder = get_object_or_404(Folder, pk=pk)
    if request.method == "PATCH":
        serializer = FolderSerializer(folder, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    with transaction.atomic():
        StoredFile.objects.filter(folder=folder).update(folder=None, updated_at=timezone.now())
        folder.delete()
    return Response(status=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# Files: list, upload, detail, reorder
# ---------------------------------------------------------------------------
@api_view(["GET"])
def file_list(request):
    qs = StoredFile.objects.select_related("folder")
    search = (request.query_params.get("search") or "").strip()
    folder_param = request.query_params.get("folder")
    kind = (request.query_params.get("kind") or "").strip()

    if search:
        qs = qs.filter(name__icontains=search)
    elif folder_param == "root":
        qs = qs.filter(folder__isnull=True)
    elif folder_param not in (None, "", "all"):
        try:
            qs = qs.filter(folder_id=int(folder_param))
        except ValueError as exc:
            raise ValidationError({"folder": "Invalid folder."}) from exc

    if kind:
        if kind not in {KIND_DOC, KIND_TEXT, KIND_PDF, KIND_IMAGE}:
            raise ValidationError({"kind": "Invalid file kind."})
        qs = qs.filter(kind=kind)

    return Response(StoredFileSerializer(qs.order_by("position", "id"), many=True).data)


@api_view(["POST"])
@parser_classes([MultiPartParser, FormParser])
def file_upload(request):
    uploads = request.FILES.getlist("files")
    if not uploads:
        return Response({"detail": "No files were included."}, status=status.HTTP_400_BAD_REQUEST)

    folder = _resolve_folder(request.data.get("folder"))

    prepared: list[tuple[str, str, str, UploadedFile]] = []
    errors: list[str] = []
    for uploaded in uploads:
        name = sanitize_filename(uploaded.name or "untitled")
        kind = kind_for_name(name)
        if kind is None:
            errors.append(f"{name}: unsupported file type. Allowed: {ALLOWED_EXTENSIONS_LABEL}.")
            continue
        if uploaded.size is not None and uploaded.size > settings.MAX_UPLOAD_BYTES:
            errors.append(f"{name}: larger than the {settings.MAX_UPLOAD_BYTES // (1024 * 1024)} MB upload limit.")
            continue
        prepared.append((name, kind, mime_for_name(name), uploaded))

    if errors:
        return Response({"detail": " ".join(errors), "errors": errors}, status=status.HTTP_400_BAD_REQUEST)

    created: list[StoredFile] = []
    storage = get_storage()
    try:
        for name, kind, mime, uploaded in prepared:
            data = uploaded.read()
            if len(data) > settings.MAX_UPLOAD_BYTES:
                raise ValidationError(
                    {"detail": f"{name}: larger than the {settings.MAX_UPLOAD_BYTES // (1024 * 1024)} MB upload limit."}
                )
            final_name = _unique_name(folder.pk if folder else None, name)
            if len(data) == 0 and kind in {KIND_PDF, KIND_IMAGE, KIND_DOC}:
                raise ValidationError({"detail": f"{name} is empty and cannot be opened."})
            created.append(_store_blob(final_name, kind, data, folder, mime_type=mime))
    except ValidationError:
        for item in created:
            try:
                storage.delete(item.storage_key)
            except Exception:
                pass
            item.delete()
        raise
    except Exception as exc:
        for item in created:
            try:
                storage.delete(item.storage_key)
            except Exception:
                pass
            item.delete()
        logger.exception("Upload failed")
        return Response({"detail": f"Upload failed: {exc}"}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    return Response({"files": StoredFileSerializer(created, many=True).data}, status=status.HTTP_201_CREATED)


@api_view(["POST"])
def file_create(request):
    """Create a new editable document (.docx, .md, or .txt) directly in the library."""
    raw_name = str(request.data.get("name") or "").strip()
    fmt = str(request.data.get("format") or "docx").strip().lower().lstrip(".")
    if fmt not in {"docx", "md", "markdown", "txt"}:
        raise ValidationError({"format": "Format must be docx, md, or txt."})
    if not raw_name:
        raw_name = f"Untitled.{fmt}"
    name = sanitize_filename(raw_name)
    if extension_of(name) not in {"docx", "md", "markdown", "txt"}:
        name = f"{name}.{fmt}"
    kind = kind_for_name(name)
    if kind not in {KIND_DOC, KIND_TEXT}:
        raise ValidationError({"name": "Only Word (.docx), Markdown (.md), and text (.txt) files can be created."})

    folder = _resolve_folder(request.data.get("folder"))
    final_name = _unique_name(folder.pk if folder else None, name)

    if kind == KIND_DOC:
        html_content = request.data.get("html")
        if html_content is None:
            html_content = "<p></p>"
        if not isinstance(html_content, str):
            raise ValidationError({"html": "Document HTML must be a string."})
        if len(html_content) > settings.MAX_DOC_HTML_CHARS:
            raise ValidationError({"html": "Initial document content is too large."})
        data = html_to_docx(html_content, title=os.path.splitext(final_name)[0])
        mime = mime_for_name(final_name)
    else:
        text_content = request.data.get("text")
        if text_content is None:
            text_content = ""
        if not isinstance(text_content, str):
            raise ValidationError({"text": "Document text must be a string."})
        if len(text_content) > settings.MAX_CONTENT_CHARS:
            raise ValidationError({"text": "Initial document content is too large."})
        data = text_content.encode("utf-8")
        mime = mime_for_name(final_name)

    created = _store_blob(final_name, kind, data, folder, mime_type=mime)
    return Response(_serialize(created), status=status.HTTP_201_CREATED)


@api_view(["GET", "PATCH", "DELETE"])
def file_detail(request, pk: int):
    file = get_object_or_404(StoredFile.objects.select_related("folder"), pk=pk)

    if request.method == "GET":
        return Response(_serialize(file))

    if request.method == "PATCH":
        data = request.data
        changed_fields: list[str] = []

        if "name" in data:
            new_name = sanitize_filename(str(data.get("name") or ""))
            if not new_name:
                raise ValidationError({"name": "File name cannot be empty."})
            new_kind = kind_for_name(new_name)
            if new_kind is None:
                raise ValidationError({"name": f"Unsupported file type. Allowed: {ALLOWED_EXTENSIONS_LABEL}."})
            old_ext, new_ext = file.extension, extension_of(new_name)
            # Text files may switch between .txt and .md; binary formats keep their extension.
            if new_kind != file.kind or (file.kind != KIND_TEXT and new_ext != old_ext):
                raise ValidationError(
                    {"name": "Keep the file extension. Use the tools to convert between formats."}
                )
            file.name = new_name
            file.mime_type = mime_for_name(new_name)
            changed_fields += ["name", "mime_type"]

        if "folder" in data:
            folder = _resolve_folder(data.get("folder"))
            new_folder_id = folder.pk if folder else None
            if file.folder_id != new_folder_id:
                file.folder = folder
                file.position = _next_position()
                changed_fields += ["folder", "position"]

        if "position" in data:
            try:
                file.position = int(data.get("position"))
            except (TypeError, ValueError) as exc:
                raise ValidationError({"position": "Invalid position."}) from exc
            if "position" not in changed_fields:
                changed_fields.append("position")

        if not changed_fields:
            raise ValidationError({"detail": "Nothing to update. Provide name and/or folder."})

        file.updated_at = timezone.now()
        if "updated_at" not in changed_fields:
            changed_fields.append("updated_at")
        file.save(update_fields=changed_fields)
        file = get_object_or_404(StoredFile.objects.select_related("folder"), pk=file.pk)
        return Response(_serialize(file))

    # DELETE
    key = file.storage_key
    file.delete()
    try:
        get_storage().delete(key)
    except Exception:
        logger.warning("Could not delete stored object %s", key, exc_info=True)
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(["POST"])
def file_reorder(request):
    ordered_ids = request.data.get("ordered_ids")
    if not isinstance(ordered_ids, list) or not ordered_ids:
        raise ValidationError({"ordered_ids": "Provide the ordered list of file ids."})
    if len(ordered_ids) > 5000 or len({str(x) for x in ordered_ids}) != len(ordered_ids):
        raise ValidationError({"ordered_ids": "Invalid ordering."})
    try:
        ids = [int(x) for x in ordered_ids]
    except (TypeError, ValueError) as exc:
        raise ValidationError({"ordered_ids": "Invalid ordering."}) from exc
    existing = StoredFile.objects.filter(pk__in=ids).count()
    if existing != len(ids):
        raise ValidationError({"ordered_ids": "One or more files no longer exist."})
    with transaction.atomic():
        for position, file_id in enumerate(ids):
            StoredFile.objects.filter(pk=file_id).update(position=position)
    return Response({"ok": True, "count": len(ids)})


@api_view(["GET"])
def files_archive(request):
    """Download a folder (or the whole library) as a ZIP with real file bytes."""
    folder_param = (request.query_params.get("folder") or "all").strip()
    if folder_param == "all":
        files = list(StoredFile.objects.select_related("folder").order_by("folder_id", "position", "id"))
        archive_name = "All-in-one-editor-files.zip"
        use_folders = True
    elif folder_param == "root":
        files = list(StoredFile.objects.select_related("folder").filter(folder__isnull=True).order_by("position", "id"))
        archive_name = "Unfiled.zip"
        use_folders = False
    else:
        try:
            folder_id = int(folder_param)
        except ValueError as exc:
            raise ValidationError({"folder": "Invalid folder."}) from exc
        folder = get_object_or_404(Folder, pk=folder_id)
        files = list(StoredFile.objects.select_related("folder").filter(folder=folder).order_by("position", "id"))
        archive_name = f"{sanitize_filename(folder.name)}.zip"
        use_folders = False

    storage = get_storage()
    buffer = io.BytesIO()
    used_names: set[str] = set()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for item in files:
            try:
                data = storage.read(item.storage_key)
            except Exception:
                logger.warning("Could not read stored object %s for archive", item.storage_key, exc_info=True)
                continue
            base = sanitize_filename(item.name)
            if use_folders and item.folder_id and item.folder is not None:
                folder_name = sanitize_filename(item.folder.name)
                arcname = f"{folder_name}/{base}"
            else:
                arcname = base
            if arcname in used_names:
                stem, dot, ext = arcname.rpartition(".")
                counter = 2
                while True:
                    candidate = f"{stem} ({counter}).{ext}" if dot else f"{arcname} ({counter})"
                    if candidate not in used_names:
                        arcname = candidate
                        break
                    counter += 1
            used_names.add(arcname)
            archive.writestr(arcname, data)
    payload = buffer.getvalue()
    response = HttpResponse(payload, content_type="application/zip")
    ascii_name = "".join(ch if ch.isascii() and ch not in {'"', "\\"} else "_" for ch in archive_name)
    response["Content-Disposition"] = f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(archive_name)}"
    response["Content-Length"] = str(len(payload))
    response["Cache-Control"] = "private, no-store"
    return response


# ---------------------------------------------------------------------------
# File content: signed links, editor autosave, binary replace
# ---------------------------------------------------------------------------
@api_view(["GET"])
def file_link(request, pk: int):
    file = get_object_or_404(StoredFile, pk=pk)
    disposition = request.query_params.get("disposition", "inline")
    return Response(signed_link(file, request, disposition))


@api_view(["GET", "PUT"])
@parser_classes([JSONParser, MultiPartParser, FormParser])
def file_content(request, pk: int):
    file = get_object_or_404(StoredFile.objects.select_related("folder"), pk=pk)
    storage = get_storage()
    old_key = file.storage_key

    if request.method == "GET":
        # Rich, editable representation used by the document editor.  DOCX is
        # converted on the server so formatting, tables and pictures survive.
        if file.kind == KIND_DOC:
            try:
                data = storage.read(old_key)
                return Response({"kind": "doc", "html": docx_to_html(data)})
            except Exception as exc:
                logger.exception("DOCX -> HTML conversion failed")
                return Response(
                    {"detail": f"Could not open this Word document: {exc}"},
                    status=status.HTTP_422_UNPROCESSABLE_ENTITY,
                )
        if file.kind == KIND_TEXT:
            data = storage.read(old_key)
            return Response({"kind": "text", "text": data.decode("utf-8", errors="replace")})
        raise ValidationError({"detail": "This file type is opened with its own editor."})

    upload = request.FILES.get("file")
    if upload is not None:
        # Binary replace (flattened image, edited PDF, ...). Type must stay compatible.
        if upload.size is not None and upload.size > settings.MAX_UPLOAD_BYTES:
            raise ValidationError({"detail": "Replacement exceeds the upload limit."})
        data = upload.read()
        if not data:
            raise ValidationError({"detail": "Replacement file is empty."})
        if len(data) > settings.MAX_UPLOAD_BYTES:
            raise ValidationError({"detail": "Replacement exceeds the upload limit."})
        uploaded_name = sanitize_filename(upload.name or file.name)
        uploaded_kind = kind_for_name(uploaded_name)
        uploaded_ext = extension_of(uploaded_name)
        if uploaded_kind != file.kind or (file.kind != KIND_TEXT and uploaded_ext != file.extension):
            raise ValidationError({"detail": "Replacement must keep the same file format."})
        new_key = _new_key(file.extension)
        storage.save(new_key, data, file.mime_type)
        file.storage_key = new_key
        file.size = len(data)
        file.mime_type = mime_for_name(file.name)
        file.updated_at = timezone.now()
        file.save(update_fields=["storage_key", "size", "mime_type", "updated_at"])
        try:
            storage.delete(old_key)
        except Exception:
            logger.warning("Could not delete old object %s", old_key, exc_info=True)
        return Response(_serialize(file))

    # JSON autosave from the document editor
    if file.kind == KIND_TEXT:
        text = request.data.get("text")
        if not isinstance(text, str):
            raise ValidationError({"text": "Send the document text as a string."})
        if len(text) > settings.MAX_CONTENT_CHARS:
            raise ValidationError({"text": "This document is too large to autosave here."})
        data = text.encode("utf-8")
        mime = "text/markdown" if file.extension in {"md", "markdown"} else "text/plain"
    elif file.kind == KIND_DOC:
        html_content = request.data.get("html")
        if not isinstance(html_content, str):
            raise ValidationError({"html": "Send the document HTML as a string."})
        if len(html_content) > settings.MAX_DOC_HTML_CHARS:
            raise ValidationError({"html": "This document is too large to autosave here."})
        try:
            data = html_to_docx(html_content, title=file.name)
        except Exception as exc:
            logger.exception("DOCX generation failed")
            raise ValidationError({"html": "Could not build the Word document from this content."}) from exc
        mime = mime_for_name(file.name)
    else:
        raise ValidationError({"detail": "This file type is saved by uploading the edited binary instead."})

    if len(data) > settings.MAX_UPLOAD_BYTES:
        raise ValidationError({"detail": "Generated file exceeds the upload limit."})
    new_key = _new_key(file.extension)
    storage.save(new_key, data, mime)
    file.storage_key = new_key
    file.size = len(data)
    file.mime_type = mime
    file.updated_at = timezone.now()
    file.save(update_fields=["storage_key", "size", "mime_type", "updated_at"])
    try:
        storage.delete(old_key)
    except Exception:
        logger.warning("Could not delete old object %s", old_key, exc_info=True)
    return Response(_serialize(file))


@api_view(["POST"])
def file_export_pdf(request, pk: int):
    file = get_object_or_404(StoredFile.objects.select_related("folder"), pk=pk)
    if file.kind not in {KIND_DOC, KIND_TEXT}:
        raise ValidationError({"detail": "Only documents, Markdown and text files can be exported to PDF."})
    fmt = str(request.data.get("format") or "").lower()
    content = request.data.get("content")
    if fmt not in {"html", "markdown", "text"} or not isinstance(content, str):
        raise ValidationError({"detail": "Provide format (html, markdown or text) and content."})
    content_limit = settings.MAX_DOC_HTML_CHARS if fmt == "html" else settings.MAX_CONTENT_CHARS
    if len(content) > content_limit:
        raise ValidationError({"detail": "This document is too large to export here."})

    title = os.path.splitext(file.name)[0]
    try:
        if fmt == "html":
            pdf_bytes = html_to_pdf(content, title=title)
        elif fmt == "markdown":
            pdf_bytes = markdown_to_pdf(content, title=title)
        else:
            pdf_bytes = text_to_pdf(content, title=title)
    except Exception as exc:
        logger.exception("PDF export failed")
        return Response({"detail": f"PDF export failed: {exc}"}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    export_name = _unique_name(file.folder_id, f"{title}.pdf")
    created = _store_blob(export_name, KIND_PDF, pdf_bytes, file.folder, mime_type="application/pdf")
    return Response(
        {
            "file": _serialize(created),
            "download": signed_link(created, request, "attachment"),
        },
        status=status.HTTP_201_CREATED,
    )


@api_view(["POST"])
def file_convert_to_docx(request, pk: int):
    """Convert a PDF into an editable Word (.docx) file saved in the same folder."""
    file = get_object_or_404(StoredFile.objects.select_related("folder"), pk=pk)
    if file.kind != KIND_PDF:
        raise ValidationError({"detail": "Only PDF files can be converted to Word documents."})

    data = get_storage().read(file.storage_key)
    title = os.path.splitext(file.name)[0]
    try:
        docx_bytes = pdf_to_docx(data, title=title)
    except PdfConvertError as exc:
        raise ValidationError({"detail": str(exc)}) from exc
    except Exception as exc:
        logger.exception("PDF -> DOCX conversion failed")
        return Response({"detail": f"Conversion failed: {exc}"}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    out_name = _unique_name(file.folder_id, f"{title}.docx")
    created = _store_blob(out_name, KIND_DOC, docx_bytes, file.folder, mime_type=mime_for_name(out_name))
    return Response(
        {
            "file": _serialize(created),
            "download": signed_link(created, request, "attachment"),
        },
        status=status.HTTP_201_CREATED,
    )


# ---------------------------------------------------------------------------
# Tools: compress, images -> PDF, merge PDFs
# ---------------------------------------------------------------------------
@api_view(["POST"])
def tool_compress(request):
    raw_id = request.data.get("file_id")
    raw_target = request.data.get("target_bytes")
    try:
        file_id = int(raw_id)
    except (TypeError, ValueError) as exc:
        raise ValidationError({"file_id": "Choose a file to compress."}) from exc
    if isinstance(raw_target, bool):
        raise ValidationError({"target_bytes": "Enter a target size."})
    try:
        target_bytes = int(raw_target)
    except (TypeError, ValueError) as exc:
        raise ValidationError({"target_bytes": "Enter a valid target size."}) from exc
    if target_bytes < 1024:
        raise ValidationError({"target_bytes": "Target size must be at least 1 KB."})

    file = get_object_or_404(StoredFile.objects.select_related("folder"), pk=file_id)
    if file.kind not in {KIND_IMAGE, KIND_PDF}:
        raise ValidationError({"file_id": "Only images and PDFs can be compressed."})
    if target_bytes >= file.size:
        raise ValidationError({"target_bytes": "Target size must be smaller than the original file."})

    data = get_storage().read(file.storage_key)
    stem = os.path.splitext(file.name)[0]

    if file.kind == KIND_IMAGE:
        try:
            result, suggested = compress_image(data, file.name, target_bytes)
        except ImageToolError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        out_kind, out_mime = KIND_IMAGE, "image/jpeg"
        base_name = suggested
    else:
        try:
            result = compress_pdf(data, target_bytes)
        except GhostscriptUnavailable as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        except PdfToolError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        out_kind, out_mime = KIND_PDF, "application/pdf"
        base_name = f"{stem}-compressed.pdf"

    name = _unique_name(file.folder_id, base_name)
    created = _store_blob(name, out_kind, result, file.folder, mime_type=out_mime)
    return Response(
        {
            "file": _serialize(created),
            "original_size": file.size,
            "new_size": created.size,
            "target_bytes": target_bytes,
            "reached": created.size <= target_bytes,
            "download": signed_link(created, request, "attachment"),
        },
        status=status.HTTP_201_CREATED,
    )


def _parse_ids(raw) -> list[int]:
    if not isinstance(raw, list):
        raise ValidationError({"file_ids": "Choose files from your library."})
    try:
        ids = [int(x) for x in raw]
    except (TypeError, ValueError) as exc:
        raise ValidationError({"file_ids": "Invalid file selection."}) from exc
    if len(set(ids)) != len(ids):
        raise ValidationError({"file_ids": "Each file can only be chosen once."})
    return ids


def _fetch_ordered(ids: list[int], expected_kind: str) -> list[StoredFile]:
    found = StoredFile.objects.filter(pk__in=ids).select_related("folder")
    by_id = {item.pk: item for item in found}
    if len(by_id) != len(ids):
        raise ValidationError({"file_ids": "One or more files no longer exist."})
    ordered = [by_id[i] for i in ids]
    for item in ordered:
        if item.kind != expected_kind:
            raise ValidationError({"file_ids": f"'{item.name}' is not the right type for this tool."})
    return ordered


def _safe_pdf_name(raw, fallback: str) -> str:
    name = sanitize_filename(str(raw or fallback))
    if not name.lower().endswith(".pdf"):
        name = f"{name}.pdf"
    if kind_for_name(name) != KIND_PDF:
        raise ValidationError({"name": "Enter a valid PDF name."})
    return name


@api_view(["POST"])
def tool_images_to_pdf(request):
    ids = _parse_ids(request.data.get("file_ids"))
    if not ids:
        raise ValidationError({"file_ids": "Choose at least one image."})
    if len(ids) > 80:
        raise ValidationError({"file_ids": "Please combine 80 images or fewer at a time."})
    images = _fetch_ordered(ids, KIND_IMAGE)
    page_size = str(request.data.get("page_size") or "fit").lower()
    if page_size not in {"fit", "a4"}:
        raise ValidationError({"page_size": "Page size must be 'fit' or 'a4'."})
    folder = _resolve_folder(request.data.get("folder"))
    name = _safe_pdf_name(request.data.get("name"), "Images.pdf")

    storage = get_storage()
    try:
        payload = [(storage.read(item.storage_key), item.name) for item in images]
        pdf_bytes = images_to_pdf(payload, page_size=page_size)
    except (ImageToolError, FileNotFoundError) as exc:
        raise ValidationError({"detail": str(exc)}) from exc

    created = _store_blob(_unique_name(folder.pk if folder else None, name), KIND_PDF, pdf_bytes, folder, "application/pdf")
    return Response(
        {"file": _serialize(created), "download": signed_link(created, request, "attachment")},
        status=status.HTTP_201_CREATED,
    )


@api_view(["POST"])
def tool_merge_pdfs(request):
    ids = _parse_ids(request.data.get("file_ids"))
    if len(ids) < 2:
        raise ValidationError({"file_ids": "Choose at least two PDFs to merge."})
    if len(ids) > 40:
        raise ValidationError({"file_ids": "Please merge 40 PDFs or fewer at a time."})
    files = _fetch_ordered(ids, KIND_PDF)
    folder = _resolve_folder(request.data.get("folder"))
    name = _safe_pdf_name(request.data.get("name"), "Merged.pdf")

    storage = get_storage()
    try:
        payload = [(storage.read(item.storage_key), item.name) for item in files]
        merged = merge_pdfs(payload)
    except (PdfToolError, FileNotFoundError) as exc:
        raise ValidationError({"detail": str(exc)}) from exc

    created = _store_blob(_unique_name(folder.pk if folder else None, name), KIND_PDF, merged, folder, "application/pdf")
    return Response(
        {"file": _serialize(created), "download": signed_link(created, request, "attachment")},
        status=status.HTTP_201_CREATED,
    )


# ---------------------------------------------------------------------------
# Dashboard summary
# ---------------------------------------------------------------------------
@api_view(["GET"])
def stats_view(request):
    aggregate = StoredFile.objects.aggregate(total_files=Count("id"), total_size=Sum("size"), last_updated=Max("updated_at"))
    by_kind = {kind: {"count": 0, "size": 0} for kind in (KIND_DOC, KIND_TEXT, KIND_PDF, KIND_IMAGE)}
    for row in StoredFile.objects.values("kind").annotate(count=Count("id"), size=Sum("size")):
        by_kind[row["kind"]] = {"count": row["count"], "size": row["size"] or 0}
    return Response(
        {
            "total_files": aggregate["total_files"] or 0,
            "total_size": aggregate["total_size"] or 0,
            "last_updated": aggregate["last_updated"],
            "folders": Folder.objects.count(),
            "by_kind": by_kind,
            "storage_backend": settings.STORAGE_BACKEND,
            "max_upload_bytes": settings.MAX_UPLOAD_BYTES,
            "file_link_ttl_seconds": settings.FILE_LINK_TTL_SECONDS,
            "ghostscript_available": bool(find_ghostscript()),
        }
    )
