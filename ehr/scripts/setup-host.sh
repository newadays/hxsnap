#!/usr/bin/env bash
# Install what the simulated EHR needs on Ubuntu 24.04+/Debian 12+: Docker with the compose
# plugin, Java 21, and the pinned Synthea jar. Safe to run again.
set -euo pipefail
EHR="$(cd "$(dirname "$0")/.." && pwd)"
SYNTHEA_VERSION=v4.0.0
SYNTHEA_SHA256=ed43c20ad40ba5c3bc724503a5af032715fe3c491620b766148e7c2361e6ecc1
SUDO=""; [ "$(id -u)" -eq 0 ] || SUDO=sudo

need=()
command -v docker >/dev/null || need+=(docker.io)
docker compose version >/dev/null 2>&1 || need+=(docker-compose-v2)
command -v java >/dev/null || need+=(openjdk-21-jre-headless)
command -v curl >/dev/null || need+=(curl)
command -v python3 >/dev/null || need+=(python3)
if [ ${#need[@]} -gt 0 ]; then
  echo "installing: ${need[*]}"
  $SUDO apt-get update -q
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -q "${need[@]}"
fi
$SUDO systemctl enable --now docker >/dev/null 2>&1 || true

if ! $SUDO docker info >/dev/null 2>&1; then
  echo "Docker is installed but not running." >&2
  if [ "$(systemd-detect-virt -c 2>/dev/null)" = lxc ]; then
    echo "This is a Proxmox LXC container: on the host run" >&2
    echo "  pct set <ctid> --features nesting=1,keyctl=1 && pct reboot <ctid>" >&2
  fi
  exit 1
fi

jar="$EHR/.cache/synthea-$SYNTHEA_VERSION.jar"
if [ ! -f "$jar" ]; then
  mkdir -p "$EHR/.cache"
  curl -fL --retry 3 -o "$jar.part" \
    "https://github.com/synthetichealth/synthea/releases/download/$SYNTHEA_VERSION/synthea-with-dependencies.jar"
  mv "$jar.part" "$jar"
fi
echo "$SYNTHEA_SHA256  $jar" | sha256sum -c --quiet || { echo "Synthea jar checksum mismatch" >&2; exit 1; }
echo "host ready: $(docker --version), $(java -version 2>&1 | head -1), Synthea $SYNTHEA_VERSION"
