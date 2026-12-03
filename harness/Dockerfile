# syntax=docker/dockerfile:1
#
# Build from the repository root, so the workspace lockfile is in the context:
#
#   docker build -f harness/Dockerfile --target test .
#   docker build -f harness/Dockerfile -t agentic-lab/harness .
#
# Dockerfile.dockerignore beside this file keeps everything else, .env
# included, out of the build context.

# node:24-slim, pinned by the digest of its multi-platform index as pulled on 3 December 2026.
ARG NODE_IMAGE=node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

FROM ${NODE_IMAGE} AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY harness/package.json harness/
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM deps AS build
COPY tsconfig.base.json eslint.config.js ./
COPY harness/ harness/
RUN npm run build --workspace harness

FROM build AS test
RUN npm run typecheck --workspace harness && npm run lint --workspace harness && npm test --workspace harness

# The run-time dependency alone: the pinned SDK and the native binary for
# this platform with glibc. The SDK's peer dependencies are left out,
# because its root entry carries its own copies of them. npm installs the
# musl binary beside the glibc one, so only the glibc one is copied on.
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY harness/package.json harness/
RUN npm ci --ignore-scripts --no-audit --no-fund --workspace harness --omit=dev --omit=peer \
 && mkdir -p /sdk/@anthropic-ai \
 && cp -a node_modules/@anthropic-ai/claude-agent-sdk "node_modules/@anthropic-ai/claude-agent-sdk-linux-$(node -p process.arch)" /sdk/@anthropic-ai/

FROM ${NODE_IMAGE} AS runtime
# The agent works with a shell, git, npm, npx and the ordinary command-line
# tools of the base image. npm stays so that the agent can run the
# repository's own scripts (npm run check, npx vitest) against the
# read-only dependency cache. It cannot install anything: the agent's only
# peer is its egress proxy, which forwards model calls and nothing else.
# corepack and yarn go.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/corepack /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v* \
      /usr/local/bin/docker-entrypoint.sh
# An unprivileged user with a fixed id. Its home is a temporary file system
# at run time. /workspace and /out belong to it, so that a fresh named volume
# mounted there takes that ownership.
RUN groupadd --gid 10001 agent \
 && useradd --uid 10001 --gid 10001 --home-dir /home/agent --shell /bin/bash --no-create-home agent \
 && mkdir -p /home/agent /workspace /out /task \
 && chown 10001:10001 /home/agent /workspace /out
WORKDIR /app
COPY --from=prod-deps /sdk ./node_modules
COPY --from=build /repo/harness/package.json ./harness/package.json
COPY --from=build /repo/harness/dist/src ./harness/dist/src
ENV NODE_ENV=production
USER 10001:10001
WORKDIR /workspace
ENTRYPOINT ["node", "/app/harness/dist/src/main.js"]
