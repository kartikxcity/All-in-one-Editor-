from __future__ import annotations

import mimetypes
import os
import posixpath
import re
import unicodedata

from django.conf import settings
from django.db import models
from django.utils import timezone

KIND_DOC = "doc"
KIND_TEXT = "text"
KIND_PDF = "pdf"
KIND_IMAGE = "image"

KIND_CHOICES = [
    (KIND_DOC, "Document"),
    (KIND_TEXT, "Text"),
    (KIND_PDF, "PDF"),
    (KIND_IMAGE, "Image"),
]

ALLOWED_EXTENSIONS = {
    "docx": KIND_DOC,
    "txt": KIND_TEXT,
    "md": KIND_TEXT,
    "markdown": KIND_TEXT,
    "pdf": KIND_PDF,
    "png": KIND_IMAGE,
    "jpg": KIND_IMAGE,
    "jpeg": KIND_IMAGE,
    "webp": KIND_IMAGE,
    "gif": KIND_IMAGE,
    "bmp": KIND_IMAGE,
}

MIME_OVERRIDES = {
    "md": "text/markdown",
    "markdown": "text/markdown",
    "txt": "text/plain",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pdf": "application/pdf",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "gif": "image/gif",
    "bmp": "image/bmp",
}


def extension_of(name: str) -> str:
    return os.path.splitext(name)[1].lower().lstrip(".")


def kind_for_name(name: str) -> str | None:
    return ALLOWED_EXTENSIONS.get(extension_of(name))


def mime_for_name(name: str) -> str:
    ext = extension_of(name)
    return MIME_OVERRIDES.get(ext) or mimetypes.guess_type(name)[0] or "application/octet-stream"


def sanitize_filename(name: str, fallback: str = "untitled") -> str:
    """Strip paths, control characters and characters that upset storage/URLs."""
    name = (name or "").replace("\\", "/")
    name = posixpath.basename(name).strip()
    name = unicodedata.normalize("NFC", name)
    name = re.sub(r"[\x00-\x1f\x7f]", "", name)
    name = re.sub(r'[<>:"/\\|?*]', "-", name)
    name = name.strip(" .")
    if not name:
        name = fallback
    if len(name) > 200:
        stem, ext = os.path.splitext(name)
        name = stem[: 200 - len(ext)] + ext
    return name


class GoogleIdentity(models.Model):
    owner = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    email = models.EmailField(unique=True, null=True)  # Unset only for a legacy owner.
    subject = models.CharField(max_length=255, unique=True, null=True)  # Bound on first login.


class Folder(models.Model):
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    name = models.CharField(max_length=80)
    position = models.IntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["position", "name", "id"]

    def __str__(self) -> str:
        return self.name


class StoredFile(models.Model):
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    folder = models.ForeignKey(
        Folder,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="files",
    )
    name = models.CharField(max_length=255)
    kind = models.CharField(max_length=12, choices=KIND_CHOICES, db_index=True)
    mime_type = models.CharField(max_length=127)
    size = models.BigIntegerField(default=0)
    storage_key = models.CharField(max_length=500, unique=True)
    position = models.IntegerField(default=0, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["position", "id"]
        indexes = [models.Index(fields=["folder", "position"])]

    def __str__(self) -> str:
        return self.name

    @property
    def extension(self) -> str:
        return extension_of(self.name)

    @property
    def is_editable(self) -> bool:
        return self.kind in {KIND_DOC, KIND_TEXT, KIND_PDF, KIND_IMAGE}

    def touch(self, *, size: int | None = None) -> None:
        if size is not None:
            self.size = size
        self.updated_at = timezone.now()
