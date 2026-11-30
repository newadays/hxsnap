#!/usr/bin/env bash
# Limit who can reach the simulated EHR's two ports. Allowed sources come from ehr/.env as
# comma-separated IPs or CIDRs; empty = no rules. This machine itself (localhost) always can.
#   HAPI_PORT (8080), HAPI_ALLOW_FROM: Docker's published ports bypass ufw, so these rules go
#     in Docker's DOCKER-USER chain. Typically the LAN (192.168.x.0/24).
#   HXSNAP_PORT (8787), HXSNAP_ALLOW_FROM: the HxSnap page and API (scripts/app.sh), a host
#     process, so the INPUT chain. Typically only the reverse proxy.
# Usage: scripts/firewall.sh            apply the rules now
#        scripts/firewall.sh --install  also re-apply them at every boot (systemd)
set -euo pipefail
EHR="$(cd "$(dirname "$0")/.." && pwd)"
set -a; . "$EHR/.env"; set +a
PORT="${HAPI_PORT:-8080}"; TAG="hxsnap-ehr"

# Remove our earlier rules, then add them again.
for chain in DOCKER-USER INPUT; do
  while read -r rule; do
    eval "iptables ${rule/-A /-D }"
  done < <(iptables -S "$chain" 2>/dev/null | grep -- "--comment $TAG" || true)
done

if [ -n "${HAPI_ALLOW_FROM:-}" ] && [ "${HAPI_BIND:-127.0.0.1}" != 127.0.0.1 ]; then
  match=(-p tcp -m conntrack --ctorigdstport "$PORT" --ctdir ORIGINAL -m comment --comment "$TAG")
  iptables -I DOCKER-USER "${match[@]}" -j DROP
  IFS=, read -ra allow <<< "$HAPI_ALLOW_FROM"
  for src in "${allow[@]}"; do iptables -I DOCKER-USER -s "$src" "${match[@]}" -j RETURN; done
  echo "port $PORT: allowed from $HAPI_ALLOW_FROM only"
else
  echo "port $PORT: no source rules (HAPI_BIND is localhost or HAPI_ALLOW_FROM is empty)"
fi

APP_PORT="${HXSNAP_PORT:-8787}"
if [ -n "${HXSNAP_ALLOW_FROM:-}" ]; then
  match=(-p tcp --dport "$APP_PORT" -m comment --comment "$TAG")
  iptables -I INPUT "${match[@]}" -j DROP
  IFS=, read -ra allow <<< "$HXSNAP_ALLOW_FROM"
  for src in "${allow[@]}" 127.0.0.0/8; do iptables -I INPUT -s "$src" "${match[@]}" -j ACCEPT; done
  echo "port $APP_PORT: allowed from $HXSNAP_ALLOW_FROM and localhost only"
else
  echo "port $APP_PORT: no source rules (HXSNAP_ALLOW_FROM is empty)"
fi

if [ "${1:-}" = --install ]; then
  cat > /etc/systemd/system/hxsnap-ehr-firewall.service <<EOT
[Unit]
Description=HxSnap EHR: limit access to HAPI's port
After=docker.service
Requires=docker.service
PartOf=docker.service

[Service]
Type=oneshot
ExecStart=$EHR/scripts/firewall.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target docker.service
EOT
  systemctl daemon-reload && systemctl enable -q hxsnap-ehr-firewall.service
  echo "installed hxsnap-ehr-firewall.service"
fi
