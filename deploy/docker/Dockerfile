# syntax=docker/dockerfile:1.7
#
# Build context is the repository root:
#   docker build -f deploy/docker/Dockerfile --target api         -t semestra-api .
#   docker build -f deploy/docker/Dockerfile --target api-office  -t semestra-api:office .
#   docker build -f deploy/docker/Dockerfile --target allinone    -t semestra-allinone .
#   docker build -f deploy/docker/Dockerfile --target allinone-local -t semestra-allinone:local .
#
# Targets:
#   api         FastAPI backend only
#   api-office  api + headless LibreOffice for converting legacy Office files
#   allinone    api + the built SPA served from the same origin (self-hosting)
#   allinone-local  allinone + local OCR of scanned pages (PaddleOCR) and local embedding for
#               search (llama.cpp), both on the CPU (models are downloaded into /data when first
#               needed); for self-hosting, amd64 and arm64

# trixie: its SQLite (3.46) has the FTS5 contentless_delete option the files index needs (>= 3.43).
ARG PYTHON_IMAGE=python:3.14-slim-trixie
ARG NODE_IMAGE=node:26-slim

# ---- backend dependencies ------------------------------------------------------------------
FROM ${PYTHON_IMAGE} AS api-builder
COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/opt/venv
WORKDIR /build
COPY apps/api/pyproject.toml apps/api/uv.lock apps/api/.python-version ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-install-project
COPY apps/api/src ./src
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-editable

# The same plus the `ocr` extra (PaddleOCR, ONNX Runtime) and llama.cpp, the release Semestra
# names, for the allinone-local image.
FROM api-builder AS api-builder-local
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-editable --extra ocr
RUN /opt/venv/bin/semestra local-engine /opt/llama

# ---- backend runtime -----------------------------------------------------------------------
# Everything but the virtualenv, shared by api and allinone-local (which has its own).
FROM ${PYTHON_IMAGE} AS runtime
# System libraries for the document pipeline (M07) belong in this layer.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 semestra \
    && useradd --uid 10001 --gid 10001 --create-home --shell /usr/sbin/nologin semestra \
    && mkdir -p /app /data \
    && chown semestra:semestra /app /data
COPY --chown=semestra:semestra apps/api/alembic.ini /app/alembic.ini
COPY --chown=semestra:semestra apps/api/migrations /app/migrations
COPY --chown=semestra:semestra THIRD_PARTY_NOTICES.md /app/THIRD_PARTY_NOTICES.md
COPY deploy/docker/entrypoint.sh /usr/local/bin/semestra-entrypoint
RUN chmod 0755 /usr/local/bin/semestra-entrypoint
ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    SEMESTRA_ENV=prod \
    SEMESTRA_DATA_DIR=/data \
    SEMESTRA_DATABASE_URL=sqlite:////data/semestra.db \
    SEMESTRA_STORAGE_LOCAL_ROOT=/data/storage
WORKDIR /app
USER semestra
VOLUME /data
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=3)"]
ENTRYPOINT ["semestra-entrypoint"]
CMD ["semestra", "serve", "--host", "0.0.0.0", "--port", "8000"]

FROM runtime AS api
COPY --from=api-builder /opt/venv /opt/venv

# ---- backend + LibreOffice -----------------------------------------------------------------
FROM api AS api-office
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*
USER semestra

# ---- frontend build ------------------------------------------------------------------------
# Static files, so it runs on the build machine's platform even in a multi-arch build.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS web-builder
# Keep in sync with "packageManager" in the root package.json.
ARG PNPM_VERSION=12.14.0
RUN npm install --global "pnpm@${PNPM_VERSION}"
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/api-client/package.json packages/api-client/package.json
COPY packages/desktop-bridge packages/desktop-bridge
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@semestra/web..."
COPY apps/web apps/web
COPY packages/api-client packages/api-client
# The About page and the "What's new" dialog read them (apps/web/src/modules/settings), with the
# names of the areas the notes are grouped by.
COPY release-notes release-notes
COPY .changeset/areas.json .changeset/areas.json
# Empty origin = same-origin requests, which is what the all-in-one image serves.
ARG VITE_API_ORIGIN=""
# Optional, baked into the bundle. The published image is shared by every self-hosted install, so
# releases leave these empty; set them with --build-arg on your own build.
ARG VITE_SENTRY_DSN=""
ARG VITE_SENTRY_TRACES_SAMPLE_RATE=""
ARG VITE_EMAIL_DOMAINS=""
ENV VITE_API_ORIGIN=${VITE_API_ORIGIN} \
    VITE_SENTRY_DSN=${VITE_SENTRY_DSN} \
    VITE_SENTRY_TRACES_SAMPLE_RATE=${VITE_SENTRY_TRACES_SAMPLE_RATE} \
    VITE_EMAIL_DOMAINS=${VITE_EMAIL_DOMAINS}
RUN pnpm --filter @semestra/web build
# A compressed copy beside each file worth it: the API sends those (core/webapp.py).
RUN find apps/web/dist -type f -size +1k \
    \( -name '*.js' -o -name '*.mjs' -o -name '*.css' -o -name '*.html' -o -name '*.wasm' \) \
    -exec gzip -9 --keep --no-name {} +

# ---- all-in-one ----------------------------------------------------------------------------
FROM api AS allinone
COPY --from=web-builder --chown=semestra:semestra /repo/apps/web/dist /app/web
ENV SEMESTRA_SERVE_WEB=true \
    SEMESTRA_WEB_DIST_DIR=/app/web

# ---- all-in-one with local OCR and embedding (self-hosting) --------------------------------
# Built from the shared runtime rather than allinone, so the image has one virtualenv, not two.
FROM runtime AS allinone-local
USER root
# OpenCV (pulled in by PaddleOCR) links against the first two, llama.cpp against the last.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0t64 libgomp1 \
    && rm -rf /var/lib/apt/lists/*
USER semestra
COPY --from=api-builder-local /opt/venv /opt/venv
COPY --from=api-builder-local /opt/llama /opt/llama
COPY --from=web-builder --chown=semestra:semestra /repo/apps/web/dist /app/web
# No model is in the image: each downloads into the data volume the first time it is needed,
# with progress in the app. This one is used until a user picks another in settings
# (PP-OCRv6_small|medium; embedding: multilingual-e5-small, qwen3-embedding-0.6b). Embedding
# models go to /data/models/embedding.
ARG LOCAL_OCR_MODEL=PP-OCRv6_medium
ARG LOCAL_EMBEDDING_MODEL=multilingual-e5-small
ENV SEMESTRA_SERVE_WEB=true \
    SEMESTRA_WEB_DIST_DIR=/app/web \
    SEMESTRA_LOCAL_OCR=true \
    SEMESTRA_LOCAL_OCR_MODEL=${LOCAL_OCR_MODEL} \
    SEMESTRA_LOCAL_EMBEDDING=true \
    SEMESTRA_LOCAL_ENGINE_DIR=/opt/llama \
    SEMESTRA_LOCAL_EMBEDDING_MODEL=${LOCAL_EMBEDDING_MODEL} \
    PADDLE_PDX_CACHE_HOME=/data/ocr-models \
    PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK=True
