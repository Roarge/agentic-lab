# The image of the runner's dependency helper and verification containers:
# Node 24 slim with npm, pinned by digest, and a user for uid 10001. Without
# that user os.userInfo() fails, and some tools call it (the n8n node CLI
# among them). Nothing else is added. Built from the repository root:
#
#   docker build -f services/runner/verify.Dockerfile -t agentic-lab/verify .
FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
RUN groupadd --gid 10001 agent \
 && useradd --uid 10001 --gid 10001 --home-dir /home/agent --no-create-home --shell /usr/sbin/nologin agent
USER 10001:10001
