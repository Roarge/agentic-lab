# syntax=docker/dockerfile:1
#
# Build from the repository root, so the workspace lockfile is in the context:
#
#   docker build -f services/runner/Dockerfile --target test .
#   docker build -f services/runner/Dockerfile -t agentic-lab/runner .
#
# Dockerfile.dockerignore beside this file keeps everything else, .env
# included, out of the build context.

# node:24-slim, pinned by the digest of its multi-platform index as pulled on 3 December 2026.
ARG NODE_IMAGE=node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

FROM ${NODE_IMAGE} AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY services/runner/package.json services/runner/
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM deps AS build
COPY tsconfig.base.json eslint.config.js ./
COPY services/runner/ services/runner/
RUN npm run build --workspace services/runner

# The inspection tests build real git repositories, so this stage has git.
FROM build AS test
# The socket proxy's patterns in compose.yaml are tested against the runner's names,
# and the runner's map of upstream hosts to providers against config/models.yaml
# and the generated table of models.
COPY compose.yaml ./
COPY config/models.yaml config/
COPY config/generated/loop-config.json config/generated/
# The characters the identity scan takes out are held equal to those clean() takes out in the workflow.
COPY workflows/src/lib/text.js workflows/src/lib/
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
RUN npm run typecheck --workspace services/runner && npm run lint --workspace services/runner && npm test --workspace services/runner

FROM ${NODE_IMAGE} AS runtime
# git with its https helper and the CA certificates it needs to reach
# GitHub. The package managers, the base image's entry point script and
# bash go. sh stays, because git starts some helpers through it, and so
# do rm and chmod from coreutils, which remove the trees a run filled.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v* \
      /usr/local/bin/docker-entrypoint.sh /usr/bin/apt* /usr/bin/dpkg* /var/lib/apt /var/cache/apt \
 && rm -f /usr/bin/bash /usr/bin/rbash
# The same uid as the agent user of the harness image, so that the
# directories the runner makes on the data volume are writable in the
# containers it starts. /data belongs to it, and a fresh named volume
# mounted there takes that ownership.
RUN groupadd --gid 10001 runner \
 && useradd --uid 10001 --gid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin --no-create-home runner \
 && mkdir -p /data && chown 10001:10001 /data
WORKDIR /app
COPY --from=build /repo/services/runner/package.json ./package.json
COPY --from=build /repo/services/runner/dist/src ./dist/src
# The loop's table of models, which the runner checks its map of upstream
# hosts to providers against before it starts, and takes each run's model
# and lowest prices from. It is read when the image is built, so the image
# must be built again after scripts/build-loop-config.py changes the file.
COPY config/generated/loop-config.json ./config/loop-config.json
ENV NODE_ENV=production
USER 10001:10001
EXPOSE 8090
ENTRYPOINT ["node", "dist/src/main.js"]
