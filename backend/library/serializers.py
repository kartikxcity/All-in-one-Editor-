from __future__ import annotations

from rest_framework import serializers

from .models import Folder, StoredFile


class FolderSerializer(serializers.ModelSerializer):
    file_count = serializers.SerializerMethodField()

    class Meta:
        model = Folder
        fields = ["id", "name", "position", "file_count", "created_at", "updated_at"]
        read_only_fields = ["id", "file_count", "created_at", "updated_at"]

    def get_file_count(self, obj: Folder) -> int:
        annotated = getattr(obj, "_file_count", None)
        if annotated is not None:
            return annotated
        return obj.files.count()

    def validate_name(self, value: str) -> str:
        value = " ".join((value or "").split()).strip()
        if not value:
            raise serializers.ValidationError("Folder name cannot be empty.")
        if len(value) > 80:
            raise serializers.ValidationError("Folder name must be 80 characters or fewer.")
        qs = Folder.objects.filter(owner=self.context["request"].user, name__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("A folder with that name already exists.")
        return value


class StoredFileSerializer(serializers.ModelSerializer):
    folder_name = serializers.SerializerMethodField()
    extension = serializers.CharField(read_only=True)
    is_editable = serializers.BooleanField(read_only=True)

    class Meta:
        model = StoredFile
        fields = [
            "id",
            "name",
            "kind",
            "extension",
            "mime_type",
            "size",
            "folder",
            "folder_name",
            "position",
            "is_editable",
            "created_at",
            "updated_at",
        ]

    def get_folder_name(self, obj: StoredFile) -> str | None:
        return obj.folder.name if obj.folder_id else None
