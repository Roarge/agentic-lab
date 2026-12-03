# syntax=docker/dockerfile:1
#
# Build from the repository root, so the workspace lockfile is in the context:
#
#   docker build -f services/egress/Dockerfile --target test .
#   docker build -f services/egress/Dockerfile -t agentic-lab/egress .
#
# Dockerfile.dockerignore beside this file keeps everything else, .env
# included, out of the build context.

# node:24-slim, pinned by the digest of its multi-platform index as pulled on 3 December 2026.
ARG NODE_IMAGE=node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

FROM ${NODE_IMAGE} AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY services/egress/package.json services/egress/
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM deps AS build
COPY tsconfig.base.json eslint.config.js ./
COPY services/egress/ services/egress/
RUN npm run build --workspace services/egress

FROM build AS test
RUN npm run typecheck && npm run lint && npm test

FROM ${NODE_IMAGE} AS runtime
# The service needs node and nothing else. Package managers, the entry point
# script of the base image and the shells go, the shells last because RUN
# itself uses one.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v* \
      /usr/local/bin/docker-entrypoint.sh /usr/bin/apt* /usr/bin/dpkg* /var/lib/apt /var/cache/apt \
 && rm -f /usr/bin/bash /usr/bin/rbash /usr/bin/dash /usr/bin/sh
WORKDIR /app
COPY --from=build /repo/services/egress/package.json ./package.json
COPY --from=build /repo/services/egress/dist/src ./dist/src
ENV NODE_ENV=production
# The node user of the base image, uid and gid 1000. The files above stay owned by root.
USER 1000:1000
EXPOSE 8080 8081
ENTRYPOINT ["node", "dist/src/main.js"]
