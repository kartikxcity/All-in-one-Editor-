"""API and service tests for the private document library.

Run with:  python manage.py test library
"""

from __future__ import annotations

import base64
import io
import json
import shutil
import tempfile
import zipfile
from unittest import mock

from django.conf import settings
from django.contrib.auth.models import User
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TestCase, override_settings
from django.test.client import BOUNDARY, MULTIPART_CONTENT, encode_multipart
from django.urls import reverse
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from PIL import Image
from pypdf import PdfReader, PdfWriter

from .models import Folder, StoredFile
from .services import pdf_tools
from .storage import reset_storage_cache

OWNER_PASSWORD = "Test-Passw0rd!2026"


def make_pdf(pages: int = 1) -> bytes:
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=200, height=300)
    buffer = io.BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


def make_png(width: int = 320, height: int = 240, color=(30, 120, 100)) -> bytes:
    image = Image.new("RGB", (width, height), color)
    # Add noise so the PNG is big enough to compress meaningfully.
    pixels = image.load()
    for x in range(0, width, 2):
        for y in range(0, height, 2):
            pixels[x, y] = ((x * 7) % 256, (y * 5) % 256, ((x + y) * 3) % 256)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def make_docx(text: str = "Original text") -> bytes:
    document = Document()
    document.add_paragraph(text)
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


class ApiTestCase(TestCase):
    def setUp(self):
        self.media_dir = tempfile.mkdtemp(prefix="aio-test-media-")
        self.settings_override = override_settings(
            PRIVATE_MEDIA_ROOT=self.media_dir,
            STORAGE_BACKEND="local",
            FILE_LINK_TTL_SECONDS=300,
        )
        self.settings_override.enable()
        reset_storage_cache()
        cache.clear()
        self.owner = User.objects.create_user(username="owner", password=OWNER_PASSWORD)
        self.client = Client()
        self.other_client = Client()

    def tearDown(self):
        reset_storage_cache()
        self.settings_override.disable()
        shutil.rmtree(self.media_dir, ignore_errors=True)
        cache.clear()

    # helpers ---------------------------------------------------------------
    def login(self, client: Client | None = None, remote_addr: str = "127.0.0.1") -> Client:
        client = client or self.client
        response = client.post(
            reverse("auth-login"),
            data=json.dumps({"password": OWNER_PASSWORD}),
            content_type="application/json",
            REMOTE_ADDR=remote_addr,
        )
        self.assertEqual(response.status_code, 200, response.content)
        return client

    def upload(self, name: str, content: bytes, folder=None, client: Client | None = None):
        client = client or self.client
        payload = {"files": SimpleUploadedFile(name, content)}
        if folder is not None:
            payload["folder"] = str(folder)
        return client.post(reverse("file-upload"), data=payload)

    def upload_ok(self, name: str, content: bytes, folder=None) -> dict:
        response = self.upload(name, content, folder=folder)
        self.assertEqual(response.status_code, 201, response.content)
        return response.json()["files"][0]


class AuthTests(ApiTestCase):
    def test_me_is_public_and_reports_unauthenticated(self):
        response = self.client.get(reverse("auth-me"))
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertFalse(body["authenticated"])
        self.assertEqual(body["storage_backend"], "local")
        self.assertIn("csrftoken", response.cookies)

    def test_library_requires_login(self):
        for name in ("file-list", "folder-list", "stats"):
            response = self.other_client.get(reverse(name))
            self.assertEqual(response.status_code, 403, name)

    def test_login_and_logout(self):
        client = self.login()
        self.assertEqual(client.get(reverse("auth-me")).json()["username"], "owner")

        logout_response = client.post(reverse("auth-logout"))
        self.assertEqual(logout_response.status_code, 200)
        self.assertFalse(client.get(reverse("auth-me")).json()["authenticated"])
        self.assertEqual(client.get(reverse("file-list")).status_code, 403)

    def test_wrong_password_is_rejected_and_throttled(self):
        for attempt in range(8):
            response = self.client.post(
                reverse("auth-login"),
                data=json.dumps({"password": "wrong"}),
                content_type="application/json",
            )
            self.assertEqual(response.status_code, 401, attempt)
        throttled = self.client.post(
            reverse("auth-login"),
            data=json.dumps({"password": OWNER_PASSWORD}),
            content_type="application/json",
        )
        self.assertEqual(throttled.status_code, 429)
        # A different client address is not affected.
        self.login(self.other_client, remote_addr="10.0.0.2")

    def test_empty_password_is_a_bad_request(self):
        response = self.client.post(
            reverse("auth-login"),
            data=json.dumps({"password": ""}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400)


class LibraryTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login()

    def test_upload_list_and_duplicate_names(self):
        first = self.upload_ok("notes.txt", b"hello world")
        second = self.upload_ok("notes.txt", b"second copy")
        self.assertEqual(first["name"], "notes.txt")
        self.assertEqual(second["name"], "notes (2).txt")
        self.assertEqual(first["kind"], "text")
        self.assertEqual(first["extension"], "txt")
        self.assertEqual(first["mime_type"], "text/plain")
        self.assertGreater(first["size"], 0)

        listed = self.client.get(reverse("file-list")).json()
        self.assertEqual([item["id"] for item in listed], [first["id"], second["id"]])

    def test_upload_rejects_unsupported_and_empty_binary_files(self):
        bad = self.upload("script.exe", b"MZ")
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(StoredFile.objects.count(), 0)

        empty_pdf = self.upload("empty.pdf", b"")
        self.assertEqual(empty_pdf.status_code, 400)
        self.assertEqual(StoredFile.objects.count(), 0)

        empty_txt = self.upload_ok("empty.txt", b"")
        self.assertEqual(empty_txt["size"], 0)

    def test_upload_strips_path_traversal_names(self):
        created = self.upload_ok("../../evil name.txt", b"data")
        self.assertEqual(created["name"], "evil name.txt")

    def test_folders_filtering_search_and_stats(self):
        folder = self.client.post(
            reverse("folder-list"), data=json.dumps({"name": "Invoices"}), content_type="application/json"
        )
        self.assertEqual(folder.status_code, 201)
        folder_id = folder.json()["id"]

        duplicate = self.client.post(
            reverse("folder-list"), data=json.dumps({"name": "invoices"}), content_type="application/json"
        )
        self.assertEqual(duplicate.status_code, 400)

        in_folder = self.upload_ok("invoice.txt", b"1", folder=folder_id)
        unfiled = self.upload_ok("draft.md", b"# Draft")
        self.assertEqual(in_folder["folder"], folder_id)
        self.assertEqual(in_folder["folder_name"], "Invoices")

        self.assertEqual([f["id"] for f in self.client.get(reverse("file-list"), {"folder": folder_id}).json()], [in_folder["id"]])
        self.assertEqual([f["id"] for f in self.client.get(reverse("file-list"), {"folder": "root"}).json()], [unfiled["id"]])
        self.assertEqual(len(self.client.get(reverse("file-list")).json()), 2)

        search = self.client.get(reverse("file-list"), {"search": "INVO"}).json()
        self.assertEqual([f["id"] for f in search], [in_folder["id"]])
        # Search is global, even when a folder filter is supplied.
        global_search = self.client.get(reverse("file-list"), {"search": "draft", "folder": folder_id}).json()
        self.assertEqual([f["id"] for f in global_search], [unfiled["id"]])

        by_kind = self.client.get(reverse("file-list"), {"kind": "text"}).json()
        self.assertEqual([f["id"] for f in by_kind], [in_folder["id"], unfiled["id"]])
        self.assertEqual(self.client.get(reverse("file-list"), {"kind": "pdf"}).json(), [])

        folders = self.client.get(reverse("folder-list")).json()
        self.assertEqual(folders[0]["file_count"], 1)
        self.assertIn("markdown", unfiled["mime_type"])

        stats = self.client.get(reverse("stats")).json()
        self.assertEqual(stats["total_files"], 2)
        self.assertEqual(stats["folders"], 1)
        self.assertEqual(stats["by_kind"]["text"]["count"], 2)
        self.assertEqual(stats["storage_backend"], "local")
        self.assertEqual(stats["file_link_ttl_seconds"], 300)

    def test_rename_move_and_delete_folder_unfiles_documents(self):
        folder_id = self.client.post(
            reverse("folder-list"), data=json.dumps({"name": "Work"}), content_type="application/json"
        ).json()["id"]
        text_file = self.upload_ok("todo.txt", b"a")

        renamed = self.client.patch(
            reverse("file-detail", args=[text_file["id"]]),
            data=json.dumps({"name": "todo.md"}),
            content_type="application/json",
        )
        self.assertEqual(renamed.status_code, 200, renamed.content)
        self.assertEqual(renamed.json()["extension"], "md")
        self.assertEqual(renamed.json()["mime_type"], "text/markdown")

        png = self.upload_ok("shot.png", make_png())
        bad_ext = self.client.patch(
            reverse("file-detail", args=[png["id"]]),
            data=json.dumps({"name": "shot.exe"}),
            content_type="application/json",
        )
        self.assertEqual(bad_ext.status_code, 400)
        switched_format = self.client.patch(
            reverse("file-detail", args=[png["id"]]),
            data=json.dumps({"name": "shot.jpg"}),
            content_type="application/json",
        )
        self.assertEqual(switched_format.status_code, 400)

        moved = self.client.patch(
            reverse("file-detail", args=[png["id"]]),
            data=json.dumps({"folder": folder_id}),
            content_type="application/json",
        )
        self.assertEqual(moved.status_code, 200)
        self.assertEqual(moved.json()["folder_name"], "Work")

        # Deleting the folder moves its files back to the root; it never deletes files.
        deleted = self.client.delete(reverse("folder-detail", args=[folder_id]))
        self.assertEqual(deleted.status_code, 204)
        self.assertIsNone(StoredFile.objects.get(pk=png["id"]).folder)

        # Deleting a file removes both the row and the stored blob.
        key = StoredFile.objects.get(pk=png["id"]).storage_key
        self.assertEqual(self.client.delete(reverse("file-detail", args=[png["id"]])).status_code, 204)
        self.assertFalse(StoredFile.objects.filter(pk=png["id"]).exists())
        from .storage import get_storage

        with self.assertRaises(FileNotFoundError):
            get_storage().open(key)

    def test_reorder(self):
        a = self.upload_ok("a.txt", b"a")
        b = self.upload_ok("b.txt", b"b")
        c = self.upload_ok("c.txt", b"c")
        response = self.client.post(
            reverse("file-reorder"),
            data=json.dumps({"ordered_ids": [c["id"], a["id"], b["id"]]}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)
        listed = [item["id"] for item in self.client.get(reverse("file-list")).json()]
        self.assertEqual(listed, [c["id"], a["id"], b["id"]])

        bad = self.client.post(
            reverse("file-reorder"),
            data=json.dumps({"ordered_ids": [a["id"], 999999]}),
            content_type="application/json",
        )
        self.assertEqual(bad.status_code, 400)
        duplicate = self.client.post(
            reverse("file-reorder"),
            data=json.dumps({"ordered_ids": [a["id"], a["id"]]}),
            content_type="application/json",
        )
        self.assertEqual(duplicate.status_code, 400)


class SignedLinkTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login()
        self.file = self.upload_ok("letter.txt", b"private contents")

    def test_signed_link_downloads_without_session(self):
        link = self.client.get(reverse("file-link", args=[self.file["id"]]), {"disposition": "inline"}).json()
        self.assertEqual(link["backend"], "local")
        self.assertIn("/api/blob/?token=", link["url"])
        self.assertEqual(link["disposition"], "inline")

        anonymous = Client()
        response = anonymous.get(link["url"].replace("http://testserver", ""))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(b"".join(response.streaming_content), b"private contents")
        self.assertIn("inline", response["Content-Disposition"])
        # never_cache appends its own directives, but the response must stay private and uncached.
        self.assertIn("private", response["Cache-Control"])
        self.assertIn("no-store", response["Cache-Control"])

        attachment = self.client.get(reverse("file-link", args=[self.file["id"]]), {"disposition": "attachment"}).json()
        response = anonymous.get(attachment["url"].replace("http://testserver", ""))
        self.assertIn("attachment", response["Content-Disposition"])

    def test_tampered_and_expired_tokens_are_rejected(self):
        link = self.client.get(reverse("file-link", args=[self.file["id"]])).json()
        path = link["url"].replace("http://testserver", "")
        # Flip a character in the middle of the signed token; the signature must no longer verify.
        token_start = path.index("token=") + len("token=")
        middle = token_start + 20
        flipped = "A" if path[middle] != "A" else "B"
        tampered = path[:middle] + flipped + path[middle + 1 :]
        response = self.client.get(tampered)
        self.assertEqual(response.status_code, 403)
        self.assertIn("invalid", response.json()["detail"].lower())

        with override_settings(FILE_LINK_TTL_SECONDS=-5):
            expired = self.client.get(reverse("file-link", args=[self.file["id"]])).json()
            response = self.client.get(expired["url"].replace("http://testserver", ""))
        self.assertEqual(response.status_code, 403)
        self.assertIn("expired", response.json()["detail"].lower())

    def test_blob_is_not_publicly_listed(self):
        self.assertEqual(self.client.get("/api/blob/").status_code, 403)


class ContentSaveTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login()

    def _read_link(self, file_id: int) -> bytes:
        link = self.client.get(reverse("file-link", args=[file_id])).json()
        response = self.client.get(link["url"].replace("http://testserver", ""))
        return b"".join(response.streaming_content)

    def test_text_and_markdown_autosave(self):
        text_file = self.upload_ok("notes.txt", b"old")
        response = self.client.put(
            reverse("file-content", args=[text_file["id"]]),
            data=json.dumps({"text": "new content \u2713"}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(self._read_link(text_file["id"]).decode("utf-8"), "new content \u2713")
        self.assertEqual(response.json()["id"], text_file["id"])  # same row, new blob behind the scenes
        self.assertEqual(response.json()["size"], len("new content \u2713".encode("utf-8")))

        md = self.upload_ok("readme.md", b"# Old")
        response = self.client.put(
            reverse("file-content", args=[md["id"]]),
            data=json.dumps({"text": "# New\n\nBody"}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["mime_type"], "text/markdown")

        wrong_field = self.client.put(
            reverse("file-content", args=[md["id"]]),
            data=json.dumps({"html": "<p>x</p>"}),
            content_type="application/json",
        )
        self.assertEqual(wrong_field.status_code, 400)

    def test_docx_autosave_builds_a_real_word_document(self):
        doc = self.upload_ok("report.docx", make_docx())
        html = "<h2>Heading</h2><p>Hello <strong>bold</strong> and <em>italic</em>.</p><ul><li>One</li><li>Two</li></ul>"
        response = self.client.put(
            reverse("file-content", args=[doc["id"]]),
            data=json.dumps({"html": html}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        saved = Document(io.BytesIO(self._read_link(doc["id"])))
        text = "\n".join(paragraph.text for paragraph in saved.paragraphs)
        self.assertIn("Heading", text)
        self.assertIn("Hello bold and italic.", text)
        self.assertIn("One", text)
        self.assertGreater(response.json()["size"], 1000)

    def test_binary_replace_keeps_content_type(self):
        pdf = self.upload_ok("doc.pdf", make_pdf(1))
        replacement = make_pdf(2)
        response = self.client.put(
            reverse("file-content", args=[pdf["id"]]),
            data=encode_multipart(BOUNDARY, {"file": SimpleUploadedFile("doc.pdf", replacement)}),
            content_type=MULTIPART_CONTENT,
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["size"], len(replacement))
        self.assertEqual(self._read_link(pdf["id"]), replacement)
        self.assertEqual(len(PdfReader(io.BytesIO(self._read_link(pdf["id"]))).pages), 2)

        wrong = self.client.put(
            reverse("file-content", args=[pdf["id"]]),
            data=encode_multipart(BOUNDARY, {"file": SimpleUploadedFile("doc.png", make_png())}),
            content_type=MULTIPART_CONTENT,
        )
        self.assertEqual(wrong.status_code, 400)

        # JSON autosave is not valid for binary files.
        json_attempt = self.client.put(
            reverse("file-content", args=[pdf["id"]]),
            data=json.dumps({"text": "nope"}),
            content_type="application/json",
        )
        self.assertEqual(json_attempt.status_code, 400)

    def test_export_documents_to_pdf(self):
        text_file = self.upload_ok("letter.txt", b"old")
        cases = [
            ("text", "Dear reader,\n\nThis is a plain text export.", text_file),
            ("markdown", "# Title\n\n- one\n- two\n\nSome **bold** text.", self.upload_ok("notes.md", b"# Old")),
            ("html", "<h1>Title</h1><p>Rich <em>text</em></p><ul><li>item</li></ul>", self.upload_ok("cv.docx", make_docx())),
        ]
        for fmt, content, source in cases:
            response = self.client.post(
                reverse("file-export-pdf", args=[source["id"]]),
                data=json.dumps({"format": fmt, "content": content}),
                content_type="application/json",
            )
            self.assertEqual(response.status_code, 201, f"{fmt}: {response.content}")
            body = response.json()
            self.assertEqual(body["file"]["kind"], "pdf")
            self.assertTrue(body["file"]["name"].endswith(".pdf"))
            pdf_bytes = self._read_link(body["file"]["id"])
            self.assertTrue(pdf_bytes.startswith(b"%PDF"))
            self.assertGreaterEqual(len(PdfReader(io.BytesIO(pdf_bytes)).pages), 1)
            self.assertIn("/api/blob/?token=", body["download"]["url"])

        invalid = self.client.post(
            reverse("file-export-pdf", args=[text_file["id"]]),
            data=json.dumps({"format": "docx", "content": "x"}),
            content_type="application/json",
        )
        self.assertEqual(invalid.status_code, 400)


class ToolTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login()

    def test_compress_image_to_target(self):
        big_png = make_png(900, 700)
        image = self.upload_ok("photo.png", big_png)
        target = max(4096, len(big_png) // 4)
        response = self.client.post(
            reverse("tool-compress"),
            data=json.dumps({"file_id": image["id"], "target_bytes": target}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        body = response.json()
        self.assertEqual(body["file"]["kind"], "image")
        self.assertTrue(body["file"]["name"].endswith(".jpg"))
        self.assertTrue(body["reached"])
        self.assertLessEqual(body["new_size"], target)
        self.assertEqual(body["new_size"], body["file"]["size"])
        self.assertEqual(body["original_size"], len(big_png))
        # Original stays untouched.
        self.assertEqual(StoredFile.objects.get(pk=image["id"]).size, len(big_png))

    def test_compress_validation(self):
        image = self.upload_ok("small.png", make_png(64, 64))
        too_big = self.client.post(
            reverse("tool-compress"),
            data=json.dumps({"file_id": image["id"], "target_bytes": image["size"] + 10}),
            content_type="application/json",
        )
        self.assertEqual(too_big.status_code, 400)
        zero = self.client.post(
            reverse("tool-compress"),
            data=json.dumps({"file_id": image["id"], "target_bytes": 10}),
            content_type="application/json",
        )
        self.assertEqual(zero.status_code, 400)
        text = self.upload_ok("notes.txt", b"hello")
        wrong_kind = self.client.post(
            reverse("tool-compress"),
            data=json.dumps({"file_id": text["id"], "target_bytes": 2}),
            content_type="application/json",
        )
        self.assertEqual(wrong_kind.status_code, 400)

    def test_pdf_compression_explains_missing_ghostscript(self):
        pdf = self.upload_ok("paper.pdf", make_pdf(60))
        self.assertGreater(pdf["size"], 4096)
        with mock.patch("library.views.compress_pdf", side_effect=pdf_tools.GhostscriptUnavailable("Install Ghostscript to compress PDFs.")):
            response = self.client.post(
                reverse("tool-compress"),
                data=json.dumps({"file_id": pdf["id"], "target_bytes": 2048}),
                content_type="application/json",
            )
        self.assertEqual(response.status_code, 503)
        self.assertIn("Ghostscript", response.json()["detail"])

    def test_images_to_pdf(self):
        one = self.upload_ok("one.png", make_png(200, 120))
        jpeg_buffer = io.BytesIO()
        Image.new("RGB", (150, 220), (200, 80, 60)).save(jpeg_buffer, format="JPEG")
        two = self.upload_ok("two.jpg", jpeg_buffer.getvalue())

        folder = Folder.objects.create(name="Scans", position=0)
        response = self.client.post(
            reverse("tool-images-to-pdf"),
            data=json.dumps(
                {"file_ids": [two["id"], one["id"]], "name": "Scan bundle", "page_size": "a4", "folder": folder.pk}
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        body = response.json()
        self.assertEqual(body["file"]["name"], "Scan bundle.pdf")
        self.assertEqual(body["file"]["folder"], folder.pk)
        reader = PdfReader(io.BytesIO(self._bytes(body["file"]["id"])))
        self.assertEqual(len(reader.pages), 2)
        # A4 is 595 x 842 pt; portrait and landscape pages keep A4 dimensions.
        self.assertAlmostEqual(float(reader.pages[0].mediabox.width), 595, delta=2)
        self.assertAlmostEqual(float(reader.pages[0].mediabox.height), 842, delta=2)

        wrong = self.client.post(
            reverse("tool-images-to-pdf"),
            data=json.dumps({"file_ids": [one["id"], 999999], "name": "x", "page_size": "fit"}),
            content_type="application/json",
        )
        self.assertEqual(wrong.status_code, 400)

    def _bytes(self, file_id: int) -> bytes:
        link = self.client.get(reverse("file-link", args=[file_id])).json()
        response = self.client.get(link["url"].replace("http://testserver", ""))
        return b"".join(response.streaming_content)

    def test_merge_pdfs(self):
        first = self.upload_ok("first.pdf", make_pdf(2))
        second = self.upload_ok("second.pdf", make_pdf(3))
        response = self.client.post(
            reverse("tool-merge-pdfs"),
            data=json.dumps({"file_ids": [second["id"], first["id"]], "name": "Combined.pdf", "folder": "root"}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        body = response.json()
        self.assertEqual(body["file"]["name"], "Combined.pdf")
        self.assertIsNone(body["file"]["folder"])
        reader = PdfReader(io.BytesIO(self._bytes(body["file"]["id"])))
        self.assertEqual(len(reader.pages), 5)

        only_one = self.client.post(
            reverse("tool-merge-pdfs"),
            data=json.dumps({"file_ids": [first["id"]], "name": "nope"}),
            content_type="application/json",
        )
        self.assertEqual(only_one.status_code, 400)
        wrong_type = self.client.post(
            reverse("tool-merge-pdfs"),
            data=json.dumps({"file_ids": [first["id"], second["id"], 123456]}),
            content_type="application/json",
        )
        self.assertEqual(wrong_type.status_code, 400)


class RichDocumentTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login()

    def _bytes(self, file_id: int) -> bytes:
        link = self.client.get(reverse("file-link", args=[file_id])).json()
        response = self.client.get(link["url"].replace("http://testserver", ""))
        return b"".join(response.streaming_content)

    def test_docx_autosave_keeps_formatting_tables_and_pictures(self):
        image_buffer = io.BytesIO()
        Image.new("RGB", (90, 60), (210, 40, 40)).save(image_buffer, format="PNG")
        data_url = "data:image/png;base64," + base64.b64encode(image_buffer.getvalue()).decode("ascii")
        html = (
            '<h1 style="text-align: center">Report title</h1>'
            '<p style="text-align: center"><span style="color: #c0392b; font-size: 16pt; font-family: Georgia">Big red title</span> '
            "<strong>bold</strong> and <em>italic</em></p>"
            f'<p><img src="{data_url}" width="180" height="120" alt="red box"></p>'
            "<table><tbody><tr><th><p>Name</p></th><th><p>Score</p></th></tr>"
            "<tr><td><p>Asha</p></td><td><p><strong>95</strong></p></td></tr></tbody></table>"
        )
        document = self.upload_ok("formatted.docx", make_docx())
        response = self.client.put(
            reverse("file-content", args=[document["id"]]),
            data=json.dumps({"html": html}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)

        saved_bytes = self._bytes(document["id"])
        saved = Document(io.BytesIO(saved_bytes))
        self.assertEqual(len(saved.tables), 1)
        self.assertEqual(len(saved.tables[0].rows), 2)
        self.assertEqual(saved.tables[0].cell(1, 0).text.strip(), "Asha")
        self.assertEqual(len(saved.inline_shapes), 1)
        colored = next(p for p in saved.paragraphs if "Big red title" in p.text)
        self.assertEqual(colored.alignment, WD_ALIGN_PARAGRAPH.CENTER)
        color_runs = [run for run in colored.runs if run.text.startswith("Big red title")]
        self.assertTrue(color_runs)
        self.assertEqual(str(color_runs[0].font.color.rgb), "C0392B")
        self.assertEqual(color_runs[0].font.size.pt, 16)
        self.assertEqual(color_runs[0].font.name, "Georgia")

        # Opening the document again must show the same formatting and picture.
        reopened = self.client.get(reverse("file-content", args=[document["id"]]))
        self.assertEqual(reopened.status_code, 200, reopened.content)
        self.assertEqual(reopened.json()["kind"], "doc")
        reopened_html = reopened.json()["html"]
        self.assertIn("color: #C0392B", reopened_html)
        self.assertIn("font-size: 16pt", reopened_html)
        self.assertIn("font-family: Georgia", reopened_html)
        self.assertIn("text-align: center", reopened_html)
        self.assertIn("<table>", reopened_html)
        self.assertIn("<th>", reopened_html)
        self.assertIn("data:image/png;base64,", reopened_html)
        self.assertIn("<strong>bold</strong>", reopened_html)
        self.assertIn("<em>italic</em>", reopened_html)
        self.assertIn("Asha", reopened_html)

    def test_content_get_returns_text_files(self):
        text_file = self.upload_ok("notes.txt", b"hello world")
        response = self.client.get(reverse("file-content", args=[text_file["id"]]))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"kind": "text", "text": "hello world"})

    def test_export_pdf_keeps_embedded_picture_and_styles(self):
        image_buffer = io.BytesIO()
        Image.new("RGB", (200, 120), (30, 110, 200)).save(image_buffer, format="PNG")
        data_url = "data:image/png;base64," + base64.b64encode(image_buffer.getvalue()).decode("ascii")
        html = (
            '<h1 style="text-align: center">Styled PDF</h1>'
            '<p><span style="color: #c0392b; font-size: 16pt; font-family: Georgia">Red Georgia text</span> '
            "<strong>bold</strong></p>"
            f'<p><img src="{data_url}" width="200" height="120" alt="blue box"></p>'
        )
        doc = self.upload_ok("styled.docx", make_docx())
        response = self.client.post(
            reverse("file-export-pdf", args=[doc["id"]]),
            data=json.dumps({"format": "html", "content": html}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        link = self.client.get(reverse("file-link", args=[response.json()["file"]["id"]])).json()
        pdf_bytes = b"".join(self.client.get(link["url"].replace("http://testserver", "")).streaming_content)
        self.assertTrue(pdf_bytes.startswith(b"%PDF"))
        self.assertRegex(pdf_bytes, rb"/Subtype\s*/Image")

    def test_create_document_endpoints(self):
        docx_res = self.client.post(
            reverse("file-create"),
            data=json.dumps(
                {
                    "name": "Meeting Notes",
                    "format": "docx",
                    "html": '<h1>Agenda</h1><p>H<sub>2</sub>O and x<sup>2</sup></p><div data-callout="tip"><p>Tip text</p></div>',
                }
            ),
            content_type="application/json",
        )
        self.assertEqual(docx_res.status_code, 201, docx_res.content)
        created = docx_res.json()
        self.assertEqual(created["name"], "Meeting Notes.docx")
        self.assertEqual(created["kind"], "doc")

        opened = self.client.get(reverse("file-content", args=[created["id"]]))
        self.assertEqual(opened.status_code, 200)
        opened_html = opened.json()["html"]
        self.assertIn("<sub>2</sub>", opened_html)
        self.assertIn("<sup>2</sup>", opened_html)
        self.assertIn("Tip text", opened_html)

        md_res = self.client.post(
            reverse("file-create"),
            data=json.dumps({"name": "README", "format": "md", "text": "# Hello"}),
            content_type="application/json",
        )
        self.assertEqual(md_res.status_code, 201)
        self.assertEqual(md_res.json()["name"], "README.md")

    def test_export_pdf_supports_tables_highlights_and_page_breaks(self):
        doc = self.upload_ok("multi.docx", make_docx())
        html = (
            '<h1>Page 1</h1>'
            '<p><span style="background-color: #fff176">Highlighted</span></p>'
            '<table><tbody><tr><th>Col A</th><th>Col B</th></tr><tr><td>1</td><td>2</td></tr></tbody></table>'
            '<div data-page-break="true"></div>'
            '<h2>Page 2</h2>'
            '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Done item</p></li></ul>'
        )
        response = self.client.post(
            reverse("file-export-pdf", args=[doc["id"]]),
            data=json.dumps({"format": "html", "content": html}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        pdf_bytes = self._bytes(response.json()["file"]["id"])
        reader = PdfReader(io.BytesIO(pdf_bytes))
        self.assertEqual(len(reader.pages), 2)
        self.assertIn("Col A", reader.pages[0].extract_text())
        self.assertIn("Page 2", reader.pages[1].extract_text())

    def test_convert_pdf_to_docx(self):
        from reportlab.pdfgen import canvas as rl_canvas

        buf = io.BytesIO()
        c = rl_canvas.Canvas(buf)
        c.drawString(72, 720, "Quarterly Summary")
        c.drawString(72, 690, "Revenue grew by 24 percent this year.")
        c.showPage()
        c.save()
        pdf = self.upload_ok("summary.pdf", buf.getvalue())

        response = self.client.post(reverse("file-convert-to-docx", args=[pdf["id"]]))
        self.assertEqual(response.status_code, 201, response.content)
        converted = response.json()["file"]
        self.assertEqual(converted["name"], "summary.docx")
        self.assertEqual(converted["kind"], "doc")

        opened = Document(io.BytesIO(self._bytes(converted["id"])))
        full_text = "\n".join(p.text for p in opened.paragraphs)
        self.assertIn("Quarterly Summary", full_text)
        self.assertIn("Revenue grew", full_text)


class ArchiveTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login()

    def test_folder_download_is_a_zip_with_real_file_bytes(self):
        folder = self.client.post(
            reverse("folder-list"), data=json.dumps({"name": "Project files"}), content_type="application/json"
        ).json()
        notes = self.upload_ok("notes.txt", b"plain notes", folder=folder["id"])
        picture_bytes = make_png(48, 32)
        picture = self.upload_ok("picture.png", picture_bytes, folder=folder["id"])
        word_bytes = make_docx("Word contents")
        word = self.upload_ok("report.docx", word_bytes, folder=folder["id"])
        self.assertTrue(notes["id"] and picture["id"] and word["id"])

        response = self.client.get(reverse("files-archive"), {"folder": folder["id"]})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "application/zip")
        self.assertIn("attachment", response["Content-Disposition"])
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            self.assertEqual(set(archive.namelist()), {"notes.txt", "picture.png", "report.docx"})
            self.assertEqual(archive.read("notes.txt"), b"plain notes")
            self.assertEqual(archive.read("picture.png"), picture_bytes)
            self.assertEqual(archive.read("report.docx"), word_bytes)

    def test_empty_folder_still_downloads_a_valid_archive(self):
        folder = self.client.post(
            reverse("folder-list"), data=json.dumps({"name": "Empty"}), content_type="application/json"
        ).json()
        response = self.client.get(reverse("files-archive"), {"folder": folder["id"]})
        self.assertEqual(response.status_code, 200)
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            self.assertEqual(archive.namelist(), [])


class FrontendServingTests(ApiTestCase):
    def test_spa_and_static_assets_are_served(self):
        if not (settings.FRONTEND_DIST / "index.html").exists():
            self.skipTest("Frontend has not been built yet.")
        index = self.client.get("/")
        self.assertEqual(index.status_code, 200)
        self.assertIn(b'<div id="root">', index.content)
        deep_link = self.client.get("/edit/pdf/12")
        self.assertEqual(deep_link.status_code, 200)
        self.assertIn(b'<div id="root">', deep_link.content)
        self.assertEqual(self.client.get("/static/favicon.svg").status_code, 200)
        self.assertEqual(self.client.get("/api/does-not-exist/").status_code, 404)
