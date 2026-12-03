#!/usr/bin/env bash
# Stops every run at once. Usable when n8n and the runner are both stuck,
# because the first step talks to Docker on this machine directly.
#
#   1. Removes every container that carries the run label, then every
#      network that carries it.
#   2. Asks the runner, if it answers within ten seconds, to mark the runs
#      it knows of as failed.
#
# RUNNER_INSTANCE limits the first step to the resources of one runner
# instance (the agentic-lab.runner label). COMPOSE_PROJECT names the compose
# project whose runner is asked in step 2 (default agentic-lab).
set -uo pipefail

label="agentic-lab.run"
filters=(--filter "label=${label}")
if [ -n "${RUNNER_INSTANCE:-}" ]; then
  filters+=(--filter "label=agentic-lab.runner=${RUNNER_INSTANCE}")
fi

containers="$(docker ps -aq "${filters[@]}")"
if [ -n "$containers" ]; then
  # rm -f stops and removes in one call, and does not wait for a grace period.
  # shellcheck disable=SC2086
  docker rm -f $containers >/dev/null
fi
echo "containers removed: $(printf '%s' "$containers" | grep -c . || true)"

networks="$(docker network ls -q "${filters[@]}")"
if [ -n "$networks" ]; then
  # shellcheck disable=SC2086
  docker network rm $networks >/dev/null 2>&1 || true
fi
echo "networks removed: $(printf '%s' "$networks" | grep -c . || true)"

project="${COMPOSE_PROJECT:-agentic-lab}"
runner="$(docker ps -q --filter "label=com.docker.compose.project=${project}" --filter "label=com.docker.compose.service=runner" | head -n 1)"
if [ -z "$runner" ]; then
  echo "runner: not running"
  exit 0
fi
# The runner publishes no port and listens on its loop address only, which
# the alias runner-api names, so the call is made from inside its container.
if timeout 10 docker exec "$runner" node -e '
  fetch("http://runner-api:8090/stop-all", { method: "POST", signal: AbortSignal.timeout(8000) })
    .then(async (r) => { process.stdout.write(`runner: ${r.status} ${await r.text()}\n`); process.exit(r.ok ? 0 : 1); })
    .catch(() => { process.stdout.write("runner: no answer\n"); process.exit(1); });
'; then
  exit 0
fi
echo "runner: did not confirm. The containers are gone in any case."
exit 0
