from django.conf import settings
from django.http import HttpResponse
from django.urls import include, path, re_path
from django.views.static import serve


def spa_index(request):
    """Serve the built React app for every non-API route."""
    index = settings.FRONTEND_DIST / "index.html"
    if not index.exists():
        return HttpResponse(
            "<h1>Frontend not built</h1>"
            "<p>Run <code>cd frontend &amp;&amp; npm install &amp;&amp; npm run build</code>, "
            "or use the Vite dev server at <a href='http://localhost:5173'>http://localhost:5173</a>.</p>",
            content_type="text/html",
            status=503,
        )
    return HttpResponse(index.read_bytes(), content_type="text/html; charset=utf-8")


urlpatterns = [
    path("api/", include("library.urls")),
    re_path(r"^static/(?P<path>.*)$", serve, {"document_root": settings.FRONTEND_DIST}),
    re_path(r"^(?!api/|static/).*$", spa_index),
]
