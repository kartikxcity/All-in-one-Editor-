from django.conf import settings
from django.contrib.auth.hashers import make_password
from django.db import migrations, models


def preserve_library(apps, schema_editor):
    User = apps.get_model("auth", "User")
    Folder = apps.get_model("library", "Folder")
    StoredFile = apps.get_model("library", "StoredFile")
    users = User.objects.using(schema_editor.connection.alias)
    owner = users.filter(username=settings.OWNER_USERNAME).first()
    if owner is None and users.exists():
        raise RuntimeError("Set OWNER_USERNAME to the existing owner's internal username before migrating.")
    if owner is not None:
        users.filter(pk=owner.pk).update(password=make_password(None))
    elif Folder.objects.exists() or StoredFile.objects.exists():
        owner = users.create(username=settings.OWNER_USERNAME, password=make_password(None))
    if owner is not None:
        Folder.objects.update(owner_id=owner.pk)
        StoredFile.objects.update(owner_id=owner.pk)


class Migration(migrations.Migration):
    dependencies = [("library", "0002_google_identity")]

    operations = [
        migrations.AddField("googleidentity", "email", models.EmailField(unique=True, null=True)),
        migrations.AlterField("googleidentity", "subject", models.CharField(max_length=255, unique=True, null=True)),
        migrations.AddField("folder", "owner", models.ForeignKey(settings.AUTH_USER_MODEL, models.PROTECT, null=True)),
        migrations.AddField("storedfile", "owner", models.ForeignKey(settings.AUTH_USER_MODEL, models.PROTECT, null=True)),
        migrations.RunPython(preserve_library),
        migrations.AlterField("folder", "owner", models.ForeignKey(settings.AUTH_USER_MODEL, models.PROTECT)),
        migrations.AlterField("storedfile", "owner", models.ForeignKey(settings.AUTH_USER_MODEL, models.PROTECT)),
    ]
