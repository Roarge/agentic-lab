# syntax=docker/dockerfile:1
#
# Build from the repository root, so the workspace lockfile, the policy and
# the schemas are in the context:
#
#   docker build -f services/control/Dockerfile --target test .
#   docker build -f services/control/Dockerfile -t agentic-lab/control .
#
# Dockerfile.dockerignore beside this file keeps everything else, .env
# included, out of the build context. The policy, the schemas,
# config/loop.yaml, whose budget section the ledger reads, and the routing
# table that scripts/routing-table.py writes are baked into the image, so a
# change to any of them takes a rebuild, and the image builds only from a tree
# that holds policy/policy.yaml.

# node:24-slim, pinned by the digest of its multi-platform index as pulled on 3 December 2026.
ARG NODE_IMAGE=node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

FROM ${NODE_IMAGE} AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY services/control/package.json services/control/
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM deps AS build
COPY tsconfig.base.json eslint.config.js ./
COPY services/control/ services/control/
RUN npm run build --workspace services/control

# The tests read the schemas, compose.yaml, the policy, the routing table, the
# backlog's issue texts and what is expected of each from the repository root,
# as they do in CI. None of it reaches the runtime stage unless that stage copies it. npm test covers the
# service on its fixture policy. npm run test:policy holds policy/policy.yaml
# to account, and this stage needs that file.
FROM build AS test
COPY compose.yaml ./
COPY config/loop.yaml config/
COPY config/generated/routing-table.json config/generated/
COPY schemas/ schemas/
COPY policy/policy.yaml policy/
COPY subjects/met-norway/issues/ subjects/met-norway/issues/
COPY subjects/met-norway/tasks/grading.yaml subjects/met-norway/tasks/
RUN npm run typecheck --workspace services/control && npm run lint --workspace services/control \
 && npm test --workspace services/control && npm run test:policy --workspace services/control

# Run-time dependencies only: ajv and yaml with what they need.
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY services/control/package.json services/control/
RUN npm ci --omit=dev --workspace services/control --ignore-scripts --no-audit --no-fund \
 && rm -rf node_modules/@agentic-lab node_modules/.package-lock.json

FROM ${NODE_IMAGE} AS runtime
# The service needs node and nothing else. Package managers, perl, the entry
# point script of the base image, every setuid or setgid file and the shells
# go, the shells last because RUN itself uses one. /data is made for the node
# user, so that a fresh named volume mounted there takes that ownership.
RUN mkdir -p /data && chown 1000:1000 /data \
 && find / -xdev -type f -perm /6000 -exec rm -f {} + \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v* \
      /usr/local/bin/docker-entrypoint.sh /usr/bin/apt* /usr/bin/dpkg* /var/lib/apt /var/cache/apt \
      /usr/bin/perl* /usr/share/perl /usr/share/perl5 /usr/lib/*/perl /usr/lib/*/perl-base /usr/lib/*/perl5 \
 && rm -f /usr/bin/bash /usr/bin/rbash /usr/bin/dash /usr/bin/sh
# The workspace layout is kept, so that node finds the service's own
# node_modules first and the shared ones above it.
WORKDIR /app/services/control
COPY --from=prod-deps /repo/node_modules /app/node_modules
COPY --from=prod-deps /repo/services/control/node_modules ./node_modules
COPY --from=build /repo/services/control/package.json ./package.json
COPY --from=build /repo/services/control/dist/src ./dist/src
COPY policy/policy.yaml /app/policy/
COPY config/loop.yaml /app/config/
COPY config/generated/routing-table.json /app/config/generated/
COPY schemas/policy.schema.json schemas/gate-verdict.schema.json schemas/plan.schema.json schemas/route.schema.json schemas/review-verdict.schema.json /app/schemas/
ENV NODE_ENV=production \
    CONTROL_POLICY_PATH=/app/policy/policy.yaml \
    CONTROL_SCHEMA_DIR=/app/schemas \
    CONTROL_BUDGET_PATH=/app/config/loop.yaml \
    CONTROL_ROUTING_PATH=/app/config/generated/routing-table.json \
    CONTROL_DATA_DIR=/data
# The node user of the base image, uid and gid 1000. The files above stay owned by root.
USER 1000:1000
EXPOSE 8091
ENTRYPOINT ["node", "dist/src/main.js"]
