"""Create (or update) the single owner account used to sign in.

Usage:
    python manage.py setup_owner --password "a-long-private-password"
    python manage.py setup_owner                 # reads OWNER_PASSWORD from backend/.env

There is deliberately no public sign-up endpoint and no way to create a second
account through the web app.
"""

from django.conf import settings
from django.contrib.auth.models import User
from django.core.management.base import BaseCommand, CommandError


class Command(BaseCommand):
    help = "Create or update the single private owner account."

    def add_arguments(self, parser):
        parser.add_argument("--username", default=None, help="Defaults to OWNER_USERNAME in .env")
        parser.add_argument("--password", default=None, help="Defaults to OWNER_PASSWORD in .env")

    def handle(self, *args, **options):
        username = options["username"] or settings.OWNER_USERNAME
        password = options["password"] or settings.OWNER_PASSWORD
        if not password:
            raise CommandError(
                "No password supplied. Pass --password or set OWNER_PASSWORD in backend/.env."
            )
        if len(password) < 8:
            raise CommandError("Choose a password with at least 8 characters.")

        user, created = User.objects.get_or_create(username=username)
        user.set_password(password)
        user.is_active = True
        user.save()

        # The app is single-user by design: remove any other accounts.
        others = User.objects.exclude(pk=user.pk)
        removed = others.count()
        others.delete()

        action = "Created" if created else "Updated"
        extra = f" Removed {removed} other account(s)." if removed else ""
        self.stdout.write(self.style.SUCCESS(f"{action} owner account '{username}'.{extra}"))
