from django.urls import path

from . import google_access, views

urlpatterns = [
    path("auth/me/", google_access.auth_me, name="auth-me"),
    path("auth/google/", google_access.auth_google, name="auth-google"),
    path("auth/logout/", google_access.auth_logout, name="auth-logout"),
    path("auth/access/", google_access.access_list, name="access-list"),
    path("auth/access/<int:pk>/", google_access.revoke_access, name="revoke-access"),
    path("blob/", views.blob_view, name="blob"),
    path("stats/", views.stats_view, name="stats"),
    path("folders/", views.folder_list_create, name="folder-list"),
    path("folders/<int:pk>/", views.folder_detail, name="folder-detail"),
    path("files/", views.file_list, name="file-list"),
    path("files/create/", views.file_create, name="file-create"),
    path("files/upload/", views.file_upload, name="file-upload"),
    path("files/reorder/", views.file_reorder, name="file-reorder"),
    path("files/archive/", views.files_archive, name="files-archive"),
    path("files/<int:pk>/", views.file_detail, name="file-detail"),
    path("files/<int:pk>/link/", views.file_link, name="file-link"),
    path("files/<int:pk>/content/", views.file_content, name="file-content"),
    path("files/<int:pk>/export-pdf/", views.file_export_pdf, name="file-export-pdf"),
    path("files/<int:pk>/convert-to-docx/", views.file_convert_to_docx, name="file-convert-to-docx"),
    path("tools/compress/", views.tool_compress, name="tool-compress"),
    path("tools/images-to-pdf/", views.tool_images_to_pdf, name="tool-images-to-pdf"),
    path("tools/merge-pdfs/", views.tool_merge_pdfs, name="tool-merge-pdfs"),
]
