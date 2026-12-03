#!/usr/bin/env bash
# Creates .env from .env.example and fills in the instance secrets with random
# values. Prints nothing secret. Refuses to overwrite an existing .env, because
# replacing the encryption key would make stored credentials unreadable.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -e .env ]; then
  echo ".env already exists. Leaving it untouched."
  exit 0
fi

umask 077
enc="$(openssl rand -hex 32)"
tok="$(openssl rand -hex 32)"

sed -e "s|^N8N_ENCRYPTION_KEY=.*|N8N_ENCRYPTION_KEY=${enc}|" \
    -e "s|^N8N_RUNNERS_AUTH_TOKEN=.*|N8N_RUNNERS_AUTH_TOKEN=${tok}|" \
    .env.example > .env

chmod 600 .env
echo "Created .env with generated secrets (mode 600)."
