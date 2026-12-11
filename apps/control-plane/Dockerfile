# syntax=docker/dockerfile:1
# ProcedureOS control plane: one immutable image per commit, three roles (D-02, S01-DR-039).
#   api (default):  docker run <image>
#   worker:         docker run <image> main-worker.js
#   migrate:        docker run <image> migrate.js up|status|verify
#   ops:            docker run <image> ops-cli.js dlq list --platform   (worker configuration)
# Build from the repository root:
#   docker build -f apps/control-plane/Dockerfile --build-arg POS_BUILD_SHA=$(git rev-parse HEAD) -t pos-control-plane:<sha> .
# The base image is pinned by digest (Node 22.24.0, DL-002); bump both together.
ARG NODE_IMAGE=node:22.24.0-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070

FROM ${NODE_IMAGE} AS build
ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    TURBO_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo
# Dependency layer: only the lockfile and workspace manifests, so source edits keep the cache.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm fetch
COPY . .
RUN pnpm install --frozen-lockfile --offline --filter "@procedureos/control-plane..." \
 && pnpm turbo run build --filter=@procedureos/control-plane

FROM ${NODE_IMAGE} AS runtime
ARG POS_BUILD_SHA=unknown
ARG POS_VERSION=0.0.0
ENV NODE_ENV=production \
    POS_PORT=8080 \
    POS_ADMIN_PORT=9091 \
    POS_BUILD_SHA=${POS_BUILD_SHA} \
    POS_VERSION=${POS_VERSION}
WORKDIR /app
# esbuild bundles are self-contained: no node_modules in the runtime image. Files stay owned by
# root (mode 644), so the non-root `node` user can read but not modify them.
COPY --from=build --chown=root:root /repo/apps/control-plane/dist/main-*.js* ./
COPY --from=build --chown=root:root /repo/apps/control-plane/dist/migrate.js* ./
COPY --from=build --chown=root:root /repo/apps/control-plane/dist/ops-cli.js* ./
COPY --from=build --chown=root:root /repo/apps/control-plane/migrations ./migrations
USER node
EXPOSE 8080 9091
ENTRYPOINT ["node", "--enable-source-maps"]
CMD ["main-api.js"]
