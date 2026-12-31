FROM node:22-bookworm-slim AS frontend
WORKDIR /build
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.14-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DJANGO_DEBUG=False \
    DJANGO_TRUST_PROXY_SSL=True \
    DJANGO_HSTS_SECONDS=3600 \
    DJANGO_DB_PATH=/data/db.sqlite3 \
    PRIVATE_MEDIA_ROOT=/data/private_media
RUN apt-get update && apt-get install -y --no-install-recommends ghostscript \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --user-group --create-home editor \
    && mkdir /data
WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/manage.py backend/start.py ./
COPY backend/editor_project/ ./editor_project/
COPY backend/library/ ./library/
COPY --from=frontend /build/dist /app/frontend/dist
EXPOSE 8000
CMD ["python", "start.py"]
