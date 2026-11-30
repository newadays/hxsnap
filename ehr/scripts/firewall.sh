#!/usr/bin/env bash
# Limit who can reach HAPI's published port. Docker's published ports bypass ufw, so the
# rules go in Docker's DOCKER-USER chain. Allowed sources come from HAPI_ALLOW_FROM in
# ehr/.env (comma-separated IPs or CIDRs, e.g. the LAN reverse proxy); empty = no rules.
# Connections from this machine itself (localhost) are not affected.
# Usage: scripts/firewall.sh            apply the rules now
#        scripts/firewall.sh --install  also re-apply them at every boot (systemd)
set -euo pipefail
EHR="$(cd "$(dirname "$0")/.." && pwd)"
set -a; . "$EHR/.env"; set +a
PORT="${HAPI_PORT:-8080}"; TAG="hxsnap-ehr"

# Remove our earlier rules, then add them again.
while read -r rule; do
  eval "iptables ${rule/-A /-D }"
done < <(iptables -S DOCKER-USER | grep -- "--comment $TAG" || true)

if [ -n "${HAPI_ALLOW_FROM:-}" ] && [ "${HAPI_BIND:-127.0.0.1}" != 127.0.0.1 ]; then
  match=(-p tcp -m conntrack --ctorigdstport "$PORT" --ctdir ORIGINAL -m comment --comment "$TAG")
  iptables -I DOCKER-USER "${match[@]}" -j DROP
  IFS=, read -ra allow <<< "$HAPI_ALLOW_FROM"
  for src in "${allow[@]}"; do iptables -I DOCKER-USER -s "$src" "${match[@]}" -j RETURN; done
  echo "port $PORT: allowed from $HAPI_ALLOW_FROM only"
else
  echo "port $PORT: no source rules (HAPI_BIND is localhost or HAPI_ALLOW_FROM is empty)"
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
