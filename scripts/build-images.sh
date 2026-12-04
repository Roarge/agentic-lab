#!/usr/bin/env bash
# Builds the images the runner starts and the runner itself, from the
# repository root, and tags them under the names compose.yaml gives the
# runner. Each service's test stage runs first, so an image is only tagged
# when its tests pass on Node 24. The runner image holds the loop's table of
# models, so build it again after scripts/build-loop-config.py changes
# config/generated/loop-config.json.
#
#   scripts/build-images.sh              build and tag agentic-lab/{harness,egress,runner,verify}
#   IMAGE_PREFIX=x scripts/build-images.sh   tag as x/{harness,egress,runner,verify}
#   SKIP_TESTS=1 scripts/build-images.sh     skip the test stages
set -euo pipefail

cd "$(dirname "$0")/.."
prefix="${IMAGE_PREFIX:-agentic-lab}"

# The runner image bakes in config/generated/loop-config.json, so nothing is
# built from a file that config/models.yaml has moved on from.
python3 scripts/build-loop-config.py --check >/dev/null

build() {
  local dockerfile="$1" name="$2"
  if [ "${SKIP_TESTS:-0}" != "1" ]; then
    docker build -q -f "$dockerfile" --target test . >/dev/null
  fi
  docker build -q -f "$dockerfile" -t "${prefix}/${name}" . >/dev/null
  echo "built ${prefix}/${name}"
}

build harness/Dockerfile harness
build services/egress/Dockerfile egress
build services/runner/Dockerfile runner
# The verify image has no test stage. It is Node with a user for uid 10001.
docker build -q -f services/runner/verify.Dockerfile -t "${prefix}/verify" . >/dev/null
echo "built ${prefix}/verify"
