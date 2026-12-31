"""Google sign-in and explicit, owner-managed access to private libraries."""

import secrets
import uuid
from functools import partial

from django.conf import settings
from django.contrib.auth import login, logout
from django.contrib.auth.backends import BaseBackend
from django.contrib.auth.models import User
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.shortcuts import get_object_or_404
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import csrf_protect, ensure_csrf_cookie
from google.auth import exceptions as google_errors
from google.auth.transport.requests import Request as GoogleRequest
from google.oauth2 import id_token
from rest_framework.decorators import api_view, authentication_classes, parser_classes, permission_classes
from rest_framework.parsers import JSONParser
from rest_framework.permissions import AllowAny, BasePermission
from rest_framework.response import Response

from .models import GoogleIdentity


def _email(value):
    if not isinstance(value, str):
        return None
    value = value.strip().lower()
    try:
        validate_email(value)
    except ValidationError:
        return None
    return value if len(value) <= 254 and "*" not in value else None


def _configured():
    return bool(settings.GOOGLE_CLIENT_ID and _email(settings.GOOGLE_OWNER_EMAIL))


def _is_owner(user):
    return user.is_authenticated and user.username == settings.OWNER_USERNAME


class GoogleSessionBackend(BaseBackend):
    """Restore only approved Google sessions. Old password sessions use a different backend."""

    def get_user(self, user_id):
        if not _configured():
            return None
        user = User.objects.select_related("googleidentity").filter(
            pk=user_id, is_active=True, googleidentity__subject__isnull=False,
        ).first()
        if not user or not user.googleidentity.email:
            return None
        if _is_owner(user) != (user.googleidentity.email == settings.GOOGLE_OWNER_EMAIL):
            return None
        return user


class IsOwner(BasePermission):
    def has_permission(self, request, view):
        return _is_owner(request.user)


def _state(user):
    return {
        "authenticated": user.is_authenticated,
        "username": user.googleidentity.email if user.is_authenticated else None,
        "is_owner": _is_owner(user),
        "storage_backend": settings.STORAGE_BACKEND,
    }


@api_view(["GET"])
@permission_classes([AllowAny])
@never_cache
@ensure_csrf_cookie
def auth_me(request):
    return Response(_state(request.user))


@transaction.atomic
def _approved_user(email, subject):
    if email == settings.GOOGLE_OWNER_EMAIL:
        user = User.objects.filter(username=settings.OWNER_USERNAME, is_active=True).first()
        if user is None:
            if User.objects.exists():
                return None
            user = User.objects.create_user(username=settings.OWNER_USERNAME)
        identity, _ = GoogleIdentity.objects.get_or_create(owner=user, defaults={"email": email})
    else:
        identity = GoogleIdentity.objects.select_related("owner").filter(
            email=email, owner__is_active=True,
        ).exclude(owner__username=settings.OWNER_USERNAME).first()
        if identity is None:
            return None
        user = identity.owner

    # A changed or reassigned email must never transfer an existing library.
    if identity.email not in (None, email) or identity.subject not in (None, subject):
        return None
    if identity.subject is None or identity.email is None:
        bound = GoogleIdentity.objects.filter(
            pk=identity.pk, subject=identity.subject, email=identity.email,
        ).update(subject=subject, email=email)
        if not bound:
            return None
    return user


@api_view(["GET", "POST"])
@permission_classes([AllowAny])
@authentication_classes([])
@parser_classes([JSONParser])
@never_cache
@ensure_csrf_cookie
@csrf_protect
def auth_google(request):
    if not _configured():
        return Response({"detail": "Google sign-in has not been configured."}, status=503)
    client_id = settings.GOOGLE_CLIENT_ID
    if request.method == "GET":
        nonce = request.session.setdefault("google_nonce", secrets.token_urlsafe(32))
        return Response({"client_id": client_id, "nonce": nonce})

    nonce = request.session.get("google_nonce")
    credential = request.data.get("credential") if isinstance(request.data, dict) else None
    if not nonce or not isinstance(credential, str) or not 0 < len(credential) <= 16384:
        return Response({"detail": "Refresh the page and try Google sign-in again."}, status=400)
    try:
        claims = id_token.verify_oauth2_token(credential, partial(GoogleRequest(), timeout=8), audience=client_id)
    except google_errors.TransportError:
        return Response({"detail": "Google is unavailable. Try again later."}, status=503)
    except (ValueError, google_errors.GoogleAuthError):
        return Response({"detail": "Google sign-in failed. Try again."}, status=401)

    subject = claims.get("sub")
    email = _email(claims.get("email"))
    if (
        claims.get("nonce") != nonce
        or not isinstance(subject, str)
        or not 0 < len(subject) <= 255
        or claims.get("email_verified") is not True
        or not email
    ):
        return Response({"detail": "Google sign-in could not be verified."}, status=401)
    if not email.endswith("@gmail.com") and not claims.get("hd"):
        return Response({"detail": "Use a Gmail or Google Workspace account."}, status=403)
    try:
        user = _approved_user(email, subject)
    except IntegrityError:
        user = None
    if user is None:
        return Response({"detail": "This account doesn't have access. Ask the owner to approve your email."}, status=403)
    request.session.pop("google_nonce", None)
    login(request, user)
    return Response(_state(user))


@api_view(["POST"])
def auth_logout(request):
    logout(request)
    return Response({"ok": True})


def _guests():
    return GoogleIdentity.objects.exclude(owner__username=settings.OWNER_USERNAME)


@api_view(["GET", "POST"])
@permission_classes([IsOwner])
@never_cache
def access_list(request):
    if request.method == "POST":
        email = _email(request.data.get("email") if isinstance(request.data, dict) else None)
        if not email or email == settings.GOOGLE_OWNER_EMAIL:
            return Response({"detail": "Enter another person's exact Google email."}, status=400)
        with transaction.atomic():
            identity = _guests().select_related("owner").filter(email=email).first()
            if identity is None:
                user = User.objects.create_user(username=f"member-{uuid.uuid4().hex}")
                GoogleIdentity.objects.create(owner=user, email=email)
            elif not identity.owner.is_active:
                identity.owner.is_active = True
                identity.owner.save(update_fields=["is_active"])
            else:
                return Response({"detail": "This email already has access."}, status=409)
    return Response(list(_guests().filter(owner__is_active=True).order_by("email").values("id", "email")))


@api_view(["DELETE"])
@permission_classes([IsOwner])
def revoke_access(request, pk):
    identity = get_object_or_404(_guests().select_related("owner"), pk=pk, owner__is_active=True)
    user = identity.owner
    user.is_active = False
    # Rotate the session auth hash so reapproval cannot revive a previously issued session.
    user.set_unusable_password()
    user.save(update_fields=["is_active", "password"])
    return Response(status=204)
