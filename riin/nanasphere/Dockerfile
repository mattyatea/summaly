# syntax=docker/dockerfile:1
# nanasphere の summaly のイメージ。ビルドの文脈は riin/（リポジトリのルートからは `docker build -f riin/nanasphere/Dockerfile riin`）。
# linux/amd64 だけを作る（クラスターのノードがすべて amd64 のため）。

ARG NODE_VERSION=26.13.1
ARG UV_VERSION=0.11.32

# ---- base: pnpm と依存の一覧 ----
FROM node:${NODE_VERSION}-slim AS base
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN npm install -g "$(node -p "require('./package.json').packageManager.split('+')[0]")"

# ---- build: built-nanasphere/main.js を作る ----
FROM base AS build
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsdown.nanasphere.config.ts ./
COPY src ./src
COPY bin ./bin
COPY nanasphere ./nanasphere
ARG NANASPHERE_VERSION=dev
ARG GIT_COMMIT=unknown
ARG GIT_MESSAGE=unknown
RUN NANASPHERE_VERSION="$NANASPHERE_VERSION" GIT_COMMIT="$GIT_COMMIT" GIT_MESSAGE="$GIT_MESSAGE" \
	pnpm exec tsdown --config tsdown.nanasphere.config.ts

# ---- deps: 実行に要る依存だけ（fastify は optionalDependencies なので --prod でも入る） ----
FROM base AS deps
RUN pnpm install --frozen-lockfile --prod

# ---- uv ----
FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv

# ---- runtime ----
FROM node:${NODE_VERSION}-slim AS runtime
RUN apt-get update \
	&& apt-get install -y --no-install-recommends python3 ca-certificates \
	&& rm -rf /var/lib/apt/lists/*
COPY --from=uv /uv /usr/local/bin/uv
WORKDIR /app

# curl_cffi（TLS の偽装）の CLI。仮想環境はイメージを作るときに用意し、実行時は作り直さない（UV_NO_SYNC）。
COPY tools/curl-cffi-fetcher ./tools/curl-cffi-fetcher
RUN cd tools/curl-cffi-fetcher \
	&& UV_PYTHON_DOWNLOADS=never UV_CACHE_DIR=/tmp/uv-cache uv sync --frozen --no-dev --python /usr/bin/python3 \
	&& rm -rf /tmp/uv-cache \
	&& .venv/bin/python -c "import curl_cffi; print('curl_cffi', curl_cffi.__version__)"
ENV UV_PYTHON_DOWNLOADS=never \
	UV_NO_SYNC=1 \
	UV_CACHE_DIR=/tmp/uv-cache

COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/built-nanasphere ./built
COPY nanasphere/config.toml nanasphere/strategy-bootstrap.jsonl ./nanasphere/
COPY package.json LICENSE ./

ARG NANASPHERE_VERSION=dev
ENV NODE_ENV=production \
	NANASPHERE_VERSION=${NANASPHERE_VERSION} \
	SUMMALY_CONFIG_PATH=/app/nanasphere/config.toml \
	SUMMALY_HOST=0.0.0.0 \
	SUMMALY_PORT=3000
USER node
EXPOSE 3000
CMD ["node", "built/main.js"]
