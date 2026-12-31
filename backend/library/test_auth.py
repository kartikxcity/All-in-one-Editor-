import io
import tempfile
import zipfile
from unittest.mock import ANY, patch

from django.contrib.auth import authenticate
from django.contrib.auth.models import User
from django.test import Client, TestCase, override_settings
from google.auth.exceptions import TransportError

from .models import GoogleIdentity, StoredFile
from .storage import reset_storage_cache

OWNER = "owner@gmail.com"
MEMBER = "member@gmail.com"
GOOGLE = "/api/auth/google/"
ACCESS = "/api/auth/access/"


@override_settings(OWNER_USERNAME="owner", GOOGLE_OWNER_EMAIL=OWNER, GOOGLE_CLIENT_ID="test.apps.googleusercontent.com")
class GoogleAccessTests(TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.enterContext(override_settings(PRIVATE_MEDIA_ROOT=directory.name, STORAGE_BACKEND="local"))
        reset_storage_cache()
        self.addCleanup(reset_storage_cache)
        self.verify = self.enterContext(patch("library.google_access.id_token.verify_oauth2_token"))
        self.member = Client()

    def sign_in(self, client, email=OWNER, subject="owner-id", **changes):
        config = client.get(GOOGLE).json()
        self.verify.return_value = {
            "sub": subject, "email": email, "email_verified": True, "nonce": config["nonce"], **changes,
        }
        return client.post(
            GOOGLE, {"credential": "test-credential"}, content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["csrftoken"].value,
        )

    def approve_member(self):
        self.assertTrue(self.sign_in(self.client).json()["is_owner"])
        response = self.client.post(ACCESS, {"email": "  MEMBER@GMAIL.com "})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()[0]["email"], MEMBER)
        self.assertFalse(self.sign_in(self.member, MEMBER, "member-id").json()["is_owner"])
        return response.json()[0]["id"]

    def test_no_public_signup_or_password_login(self):
        self.assertEqual(self.sign_in(self.member, MEMBER, "stranger").status_code, 403)
        self.assertFalse(User.objects.exists())
        self.assertEqual(self.client.post("/api/auth/login/", {"password": "old"}).status_code, 404)
        user = User.objects.create_user(username="owner", password="old")
        self.assertIsNone(authenticate(username="owner", password="old"))
        self.client.force_login(user, backend="django.contrib.auth.backends.ModelBackend")
        self.assertEqual(self.client.get("/api/files/").status_code, 403)
        self.assertEqual(self.client.get(ACCESS).status_code, 403)

    def test_owner_only_and_csrf(self):
        client = Client(enforce_csrf_checks=True)
        client.get(GOOGLE)
        self.assertEqual(client.post(GOOGLE, {}, content_type="application/json").status_code, 403)
        self.verify.assert_not_called()
        self.assertTrue(self.sign_in(client).json()["is_owner"])
        self.verify.assert_called_once_with("test-credential", ANY, audience="test.apps.googleusercontent.com")
        self.assertFalse(User.objects.get().has_usable_password())
        self.assertEqual(client.post(ACCESS, {"email": MEMBER}).status_code, 403)
        self.assertEqual(client.get("/api/auth/me/").json()["username"], OWNER)
        self.assertNotIn("google_nonce", client.session)

    def test_invalid_claims_and_provider_errors(self):
        for changes in ({"nonce": "other"}, {"subject": ""}, {"email_verified": False}):
            self.assertEqual(self.sign_in(self.client, **changes).status_code, 401)
        self.verify.side_effect = ValueError("invalid token")
        self.assertEqual(self.sign_in(self.client).status_code, 401)
        self.verify.side_effect = TransportError("offline")
        self.assertEqual(self.sign_in(self.client).status_code, 503)
        self.assertFalse(User.objects.exists())

    def test_incomplete_settings_deny_sign_in_and_session(self):
        self.sign_in(self.client)
        for key in ("GOOGLE_OWNER_EMAIL", "GOOGLE_CLIENT_ID"):
            with self.settings(**{key: ""}):
                self.assertEqual(self.client.get(GOOGLE).status_code, 503)
                self.assertEqual(self.client.post(GOOGLE).status_code, 503)
                self.assertEqual(self.client.get("/api/files/").status_code, 403)

    def test_legacy_owner_keeps_subject(self):
        owner = User.objects.create_user(username="owner")
        GoogleIdentity.objects.create(owner=owner, subject="original")
        self.assertEqual(self.sign_in(self.client).status_code, 403)
        self.assertEqual(self.sign_in(self.client, subject="original").json()["username"], OWNER)
        self.assertEqual(User.objects.count(), 1)

    def test_only_owner_can_grant_and_revoke(self):
        pk = self.approve_member()
        for email in (OWNER, "", "*@gmail.com", "bad address"):
            self.assertEqual(self.client.post(ACCESS, {"email": email}).status_code, 400)
        self.assertEqual(self.client.post(ACCESS, {"email": MEMBER}).status_code, 409)
        self.assertEqual(self.member.get(ACCESS).status_code, 403)
        self.assertEqual(self.member.post(ACCESS, {"email": "another@gmail.com"}).status_code, 403)
        self.assertEqual(self.member.delete(f"{ACCESS}{pk}/").status_code, 403)
        owner_pk = GoogleIdentity.objects.get(email=OWNER).pk
        self.assertEqual(self.client.delete(f"{ACCESS}{owner_pk}/").status_code, 404)
        self.assertEqual(self.sign_in(Client(), MEMBER, "new-subject").status_code, 403)

    def test_revocation_invalidates_sessions_and_reapproval_preserves_library(self):
        pk = self.approve_member()
        self.member.post("/api/files/create/", {"format": "txt", "name": "member.txt"})
        other = Client()
        self.sign_in(other, MEMBER, "member-id")
        self.assertEqual(self.client.delete(f"{ACCESS}{pk}/").status_code, 204)
        self.assertEqual(self.member.get("/api/files/").status_code, 403)
        self.assertEqual(self.sign_in(Client(), MEMBER, "member-id").status_code, 403)
        self.client.post(ACCESS, {"email": MEMBER})
        self.assertEqual(other.get("/api/files/").status_code, 403)
        self.sign_in(self.member, MEMBER, "member-id")
        self.assertEqual(self.member.get("/api/files/").json()[0]["name"], "member.txt")

    def test_workspace_requires_google_hosted_address(self):
        self.sign_in(self.client)
        self.client.post(ACCESS, {"email": "member@example.org"})
        self.assertEqual(self.sign_in(self.member, "member@example.org", "work").status_code, 403)
        self.assertEqual(self.sign_in(self.member, "member@example.org", "work", hd="example.org").status_code, 200)

    def test_libraries_are_private_in_both_directions(self):
        self.approve_member()
        for client, text in [(self.client, "owner data"), (self.member, "member data")]:
            folder = client.post("/api/folders/", {"name": "Notes"}).json()["id"]
            result = client.post("/api/files/create/", {
                "name": "secret.txt", "text": text, "format": "txt", "folder": folder,
            }).json()
            self.assertEqual(result["name"], "secret.txt")
        for client, other, text in [(self.client, self.member, "owner data"), (self.member, self.client, "member data")]:
            self.assertEqual(client.get("/api/stats/").json()["total_files"], 1)
            self.assertEqual(len(client.get("/api/folders/").json()), 1)
            files = client.get("/api/files/?search=secret").json()
            self.assertEqual(len(files), 1)
            pk, folder = files[0]["id"], files[0]["folder"]
            path = f"/api/files/{pk}/"
            link = client.get(path + "link/").json()["url"].replace("http://testserver", "")
            self.assertEqual(other.get(link).status_code, 404)
            for suffix in ("", "link/", "content/"):
                self.assertEqual(other.get(path + suffix).status_code, 404)
            for suffix in ("export-pdf/", "convert-to-docx/"):
                self.assertEqual(other.post(path + suffix).status_code, 404)
            self.assertEqual(other.delete(path).status_code, 404)
            self.assertEqual(other.delete(f"/api/folders/{folder}/").status_code, 404)
            self.assertEqual(other.post("/api/files/create/", {"folder": folder}).status_code, 400)
            self.assertEqual(other.post("/api/files/reorder/", {"ordered_ids": [pk]}, content_type="application/json").status_code, 400)
            self.assertEqual(other.get(f"/api/files/archive/?folder={folder}").status_code, 404)
            archive = client.get("/api/files/archive/")
            with zipfile.ZipFile(io.BytesIO(archive.content)) as zipped:
                self.assertEqual(zipped.namelist(), ["Notes/secret.txt"])
                self.assertEqual(zipped.read("Notes/secret.txt").decode(), text)
        self.assertEqual(StoredFile.objects.count(), 2)
