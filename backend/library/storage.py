"""Private local and R2 storage with session-protected, expiring Django links."""

from __future__ import annotations

import mimetypes
import threading
from datetime import timedelta
from urllib.parse import quote

from django.conf import settings
from django.core import signing
from django.core.exceptions import ImproperlyConfigured
from django.urls import reverse
from django.utils import timezone

BLOB_SALT = "library.private-blob.v1"


def _validate_key(key: str) -> str:
    key = (key or "").replace("\\", "/")
    if not key or key.startswith("/") or ".." in key.split("/"):
        raise ValueError("Invalid storage key")
    return key


def _mime_for(key: str, fallback: str | None = None) -> str:
    if fallback:
        return fallback
    return mimetypes.guess_type(key)[0] or "application/octet-stream"


class LocalPrivateStorage:
    name = "local"

    def __init__(self, root):
        self.root = str(root)

    def _path(self, key: str) -> str:
        import os

        key = _validate_key(key)
        return os.path.join(self.root, *key.split("/"))

    def save(self, key: str, content, mime_type: str | None = None) -> None:
        import os

        path = self._path(key)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".uploading"
        with open(tmp, "wb") as handle:
            if isinstance(content, (bytes, bytearray, memoryview)):
                handle.write(content)
            else:
                for chunk in iter(lambda: content.read(1024 * 1024), b""):
                    handle.write(chunk)
        os.replace(tmp, path)

    def open(self, key: str):
        return open(self._path(key), "rb")

    def read(self, key: str) -> bytes:
        with self.open(key) as handle:
            return handle.read()

    def delete(self, key: str) -> None:
        import os

        try:
            os.remove(self._path(key))
        except FileNotFoundError:
            pass


class R2Storage:
    name = "r2"

    def __init__(self):
        missing = [
            env_name
            for env_name, value in [
                ("R2_ACCOUNT_ID", settings.R2_ACCOUNT_ID),
                ("R2_ACCESS_KEY_ID", settings.R2_ACCESS_KEY_ID),
                ("R2_SECRET_ACCESS_KEY", settings.R2_SECRET_ACCESS_KEY),
                ("R2_BUCKET_NAME", settings.R2_BUCKET_NAME),
            ]
            if not value
        ]
        if missing:
            raise ImproperlyConfigured(
                "STORAGE_BACKEND=r2 but these settings are empty: " + ", ".join(missing)
            )
        try:
            import boto3
            from botocore.config import Config
        except ImportError as exc:  # pragma: no cover - dependency is listed
            raise ImproperlyConfigured("boto3 is required for R2 storage. Run: pip install -r requirements.txt") from exc

        endpoint = settings.R2_ENDPOINT_URL or f"https://{settings.R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
        self.bucket = settings.R2_BUCKET_NAME
        self.client = boto3.client(
            "s3",
            endpoint_url=endpoint,
            aws_access_key_id=settings.R2_ACCESS_KEY_ID,
            aws_secret_access_key=settings.R2_SECRET_ACCESS_KEY,
            region_name="auto",
            config=Config(signature_version="s3v4", retries={"max_attempts": 3, "mode": "standard"}),
        )

    def save(self, key: str, content, mime_type: str | None = None) -> None:
        key = _validate_key(key)
        extra = {"ContentType": _mime_for(key, mime_type)}
        if isinstance(content, (bytes, bytearray, memoryview)):
            self.client.put_object(Bucket=self.bucket, Key=key, Body=bytes(content), **extra)
        else:
            self.client.upload_fileobj(content, self.bucket, key, ExtraArgs=extra)

    def open(self, key: str):
        key = _validate_key(key)
        obj = self.client.get_object(Bucket=self.bucket, Key=key)
        return obj["Body"]

    def read(self, key: str) -> bytes:
        body = self.open(key)
        try:
            return body.read()
        finally:
            body.close()

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=_validate_key(key))


_storage = None
_lock = threading.Lock()


def get_storage():
    global _storage
    if _storage is None:
        with _lock:
            if _storage is None:
                backend = settings.STORAGE_BACKEND
                if backend == "r2":
                    _storage = R2Storage()
                elif backend == "local":
                    _storage = LocalPrivateStorage(settings.PRIVATE_MEDIA_ROOT)
                else:
                    raise ImproperlyConfigured(
                        f"Unknown STORAGE_BACKEND={backend!r}. Use 'local' or 'r2'."
                    )
    return _storage


def reset_storage_cache() -> None:
    global _storage
    _storage = None


def signed_link(stored_file, request, disposition: str = "inline") -> dict:
    storage = get_storage()
    disposition = "attachment" if disposition == "attachment" else "inline"
    ttl = settings.FILE_LINK_TTL_SECONDS
    token = signing.dumps({"f": stored_file.pk, "k": stored_file.storage_key, "d": disposition}, salt=BLOB_SALT)
    path = reverse("blob") + "?token=" + quote(token, safe="")
    url = request.build_absolute_uri(path) if request is not None else path
    expires_at = (timezone.now() + timedelta(seconds=ttl)).isoformat()
    return {
        "url": url,
        "expires_at": expires_at,
        "expires_in": settings.FILE_LINK_TTL_SECONDS,
        "disposition": disposition,
        "backend": storage.name,
    }
