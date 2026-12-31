#!/bin/sh
# Installs AfuCloud's site runner and Caddy on a server AfuCloud owns.
#
# Run it once on a fresh Ubuntu/Debian host as root:
#
#   curl -fsSL https://raw.githubusercontent.com/afuchat1/afucloud/main/deploy/vps-bootstrap.sh | sh
#
# It is idempotent: re-running rebuilds the runner image from the requested ref
# and restarts the containers, leaving already-deployed sites running.
#
# When it finishes, print the runner token with:
#
#   cat /srv/afucloud/runner-token
#
# and store it in the AfuCloud secret store as VPS_RUNNER_TOKEN.
set -eu

REPO="${AFU_REPO:-https://github.com/afuchat1/afucloud.git}"
REF="${AFU_REF:-main}"
DOMAIN="${AFU_DOMAIN:-135.181.26.88.sslip.io}"
ROOT="${AFU_ROOT:-/srv/afucloud}"
RUNNER_PORT="${AFU_RUNNER_PORT:-8787}"

log() { printf '\n[afucloud] %s\n' "$1"; }

log "Checking prerequisites"
if ! command -v docker >/dev/null 2>&1; then
  log "Installing Docker"
  curl -fsSL https://get.docker.com | sh
fi
if ! command -v git >/dev/null 2>&1; then
  log "Installing git"
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends git ca-certificates
fi

# 2 GB of swap keeps a build from being killed on a 1 GB server.
if [ ! -f /swapfile ] && [ "$(swapon --show --noheadings | wc -l)" -eq 0 ]; then
  log "Adding 2 GB of swap"
  fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

log "Fetching the runner from ${REPO} (${REF})"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if ! git clone --depth 1 --branch "$REF" "$REPO" "$work/afucloud" >/dev/null 2>&1; then
  git clone "$REPO" "$work/afucloud" >/dev/null 2>&1
  git -C "$work/afucloud" checkout -q "$REF"
fi

# The paused page lives in Caddy's own config mount, so a paused site is served
# by Caddy from disk without its container being touched or redeployed.
mkdir -p "$ROOT/caddy/sites" "$ROOT/caddy/paused" "$ROOT/sites" "$ROOT/runner"
rm -rf "$ROOT/runner/src"
cp -r "$work/afucloud/artifacts/build-runner/src" "$ROOT/runner/src"
cp "$work/afucloud/artifacts/build-runner/package.json" "$ROOT/runner/package.json"

log "Building the runner image"
cat > "$ROOT/runner/Dockerfile" <<'DOCKERFILE'
FROM node:22-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates ffmpeg \
    && rm -rf /var/lib/apt/lists/*
# ffmpeg/ffprobe re-encode uploaded video and audio for the media pipeline.
# pnpm: most AfuCloud repositories are pnpm workspaces, and the build runs the
# project's own install command inside this image.
RUN npm install --global pnpm@10.11.1
WORKDIR /runner
COPY . /runner
# The node base image's default CMD is a bare `node`, which exits at once
# without a TTY; the runner has to start explicitly.
CMD ["node", "src/server.mjs"]
DOCKERFILE
docker build -q -t afucloud-runner:1 "$ROOT/runner" >/dev/null

log "Configuring Caddy"
cat > "$ROOT/caddy/Caddyfile" <<'CADDYFILE'
{
	admin localhost:2019
}
import /etc/caddy/sites/*.caddy
CADDYFILE

if [ ! -f "$ROOT/runner-token" ]; then
  head -c 48 /dev/urandom | base64 | tr -d '/+=\n' | cut -c1-40 > "$ROOT/runner-token"
  chmod 600 "$ROOT/runner-token"
fi
TOKEN=$(cat "$ROOT/runner-token")

# The runner is reached over HTTPS on its own hostname, so the Worker can call
# it from anywhere without a VPN or an open admin port.
cat > "$ROOT/caddy/sites/_runner.caddy" <<RUNNERSITE
${DOMAIN} {
	reverse_proxy 127.0.0.1:${RUNNER_PORT}
}
RUNNERSITE

log "Starting Caddy"
docker rm -f afucloud-caddy >/dev/null 2>&1 || true
docker run -d --name afucloud-caddy --network host --restart unless-stopped \
  -v "$ROOT/caddy:/etc/caddy" \
  -v afucloud-caddy-data:/data \
  -v afucloud-caddy-config:/config \
  caddy:2-alpine >/dev/null

# The runner shares the host network so it can health-check the site containers
# it publishes on loopback ports, exactly as Caddy reaches them.
log "Starting the site runner"
docker rm -f afucloud-runner >/dev/null 2>&1 || true
docker run -d --name afucloud-runner --network host --restart unless-stopped \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v /usr/bin/docker:/usr/local/bin/docker:ro \
  -v "$ROOT:/srv/afucloud" \
  -e PORT="${RUNNER_PORT}" \
  -e BUILD_RUNNER_TOKEN="$TOKEN" \
  -e SITES_DIR=/srv/afucloud/sites \
  -e CADDY_SITES_DIR=/srv/afucloud/caddy/sites \
  -e CADDY_PAUSED_DIR=/srv/afucloud/caddy/paused \
  -e CADDY_PAUSED_ROOT=/etc/caddy/paused \
  -e CADDY_CONTAINER=afucloud-caddy \
  -e VPS_SITE_DOMAIN="$DOMAIN" \
  afucloud-runner:1 >/dev/null

sleep 4
docker exec afucloud-caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true

log "Waiting for the runner to answer"
for _ in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:${RUNNER_PORT}/healthz" >/dev/null 2>&1; then break; fi
  sleep 2
done

printf '\n'
printf '  Runner URL:   https://%s\n' "$DOMAIN"
printf '  Sites serve:  https://preview-<site>.%s\n' "$DOMAIN"
printf '\n'
printf '  Runner token (store it as VPS_RUNNER_TOKEN):\n'
printf '\n    %s\n\n' "$TOKEN"
printf '  Health: curl -fsS https://%s/healthz\n\n' "$DOMAIN"
