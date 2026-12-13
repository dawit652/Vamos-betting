#!/usr/bin/env bash
# Installs (or updates) mr-r, the meribets proxy (github.com/dawit652/mr-r, public), on this server as
# the systemd service `mr-r`, and points Nahubet's scraper at it (docs/plans/mr-r-board.md). Run it as
# root on the server, then deploy Nahubet as usual. From a checkout that has the branch:
#
#   cd /opt/nahubet && git fetch origin <branch>
#   bash <(git show origin/<branch>:infra/scripts/install-mr-r.sh) [env file] [compose project]
#
# What it does, stopping at the first problem (running it again is safe: it keeps the token):
#   1. Node.js 22.12 or newer (NodeSource) and Google Chrome, when missing;
#   2. the code in /opt/mr-r (branch MRR_BRANCH, default migrate-to-meribets-01ovzn: the one with
#      /api/top and /api/results), run as user `mrr`;
#   3. /opt/mr-r/proxy.env: listens on Docker's bridge address only (docker0, never the internet), port
#      8084 (MRR_PORT), a random PROXY_TOKEN made once; football only (SPORTS=6046) and its feed of the
#      best leagues on (meribets' own defaults otherwise);
#   4. ufw (when active): lets Nahubet's network reach that port, nothing else;
#   5. the service, restarted, and its /health;
#   6. the env file: SCRAPER_MERIBETS_URL and SCRAPER_MERIBETS_TOKEN (a dated copy is kept first).
# The token is never printed.
set -euo pipefail

ENV_FILE="${1:-/opt/nahubet-new/infra/.env.prod}"
PROJECT="${2:-vamos}"
DIR=/opt/mr-r
REPO=https://github.com/dawit652/mr-r.git
BRANCH="${MRR_BRANCH:-migrate-to-meribets-01ovzn}"
SERVICE=mr-r
RUN_AS=mrr
PORT="${MRR_PORT:-8084}"

say() { printf '\n== %s\n' "$*"; }
die() {
  printf '\nSTOPPED: %s\n' "$*" >&2
  exit 1
}

[[ "$(id -u)" -eq 0 ]] || die "run this as root"
[[ -f "$ENV_FILE" ]] || die "env file not found: $ENV_FILE"
# No questions from apt, and needrestart only lists services (it must never restart Docker, and so
# Nahubet, because a library was installed).
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l

say "1. Node.js and Google Chrome"
node_ok() {
  command -v node >/dev/null 2>&1 &&
    node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 12) ? 0 : 1)'
}
if ! node_ok; then
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
  bash /tmp/nodesource_setup.sh
  apt-get install -y nodejs
  rm -f /tmp/nodesource_setup.sh
fi
node_ok || die "Node.js 22.12 or newer is needed (found: $(node -v 2>/dev/null || echo none))"
echo "Node.js $(node -v)"
if ! command -v google-chrome-stable >/dev/null 2>&1; then
  curl -fsSL -o /tmp/google-chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
  apt-get install -y /tmp/google-chrome.deb
  rm -f /tmp/google-chrome.deb
fi
CHROME="$(command -v google-chrome-stable)" || die "Google Chrome did not install"
echo "$("$CHROME" --version 2>/dev/null || echo "Chrome at $CHROME")"

say "2. The code in $DIR (branch $BRANCH)"
if ! id -u "$RUN_AS" >/dev/null 2>&1; then
  useradd --system --home-dir "$DIR" --shell /usr/sbin/nologin "$RUN_AS"
fi
GIT=(git -c safe.directory="$DIR" -C "$DIR")
if [[ -d "$DIR/.git" ]]; then
  "${GIT[@]}" fetch -q origin "$BRANCH"
  "${GIT[@]}" checkout -q "$BRANCH" 2>/dev/null || "${GIT[@]}" checkout -q -b "$BRANCH" "origin/$BRANCH"
  "${GIT[@]}" merge -q --ff-only "origin/$BRANCH"
elif [[ -e "$DIR" ]]; then
  die "$DIR exists but is not a git checkout: move it away first"
else
  git clone -q -b "$BRANCH" "$REPO" "$DIR"
fi
echo "mr-r at $("${GIT[@]}" log -1 --format='%h %s')"
(cd "$DIR" && PUPPETEER_SKIP_DOWNLOAD=1 npm install --omit=dev --no-audit --no-fund --loglevel=error)

say "3. Its settings ($DIR/proxy.env)"
DOCKER_IP="$(ip -4 -o addr show dev docker0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n1)"
[[ -n "$DOCKER_IP" ]] || die "Docker's bridge docker0 has no address: is Docker running?"
LISTENING="$(ss -ltnH "sport = :$PORT" 2>/dev/null || true)"
ACTIVE="$(systemctl is-active "$SERVICE" 2>/dev/null || true)"
if [[ -n "$LISTENING" && "$ACTIVE" != "active" ]]; then
  die "port $PORT is already used by another program (choose another with MRR_PORT=<port>)"
fi
CONF="$DIR/proxy.env"
touch "$CONF"
set_key() {
  sed -i "/^$1=/d" "$CONF"
  printf '%s=%s\n' "$1" "$2" >>"$CONF"
}
set_key CHROME_PATH "$CHROME"
set_key HOST "$DOCKER_IP"
set_key PORT "$PORT"
# Football only, and the feed of the best leagues with their prices (Nahubet reads /api/top).
set_key SPORTS 6046
set_key TOP_ENABLED on
set_key RESULTS_ENABLED on
if ! grep -qE '^PROXY_TOKEN=.{32,}$' "$CONF"; then
  set_key PROXY_TOKEN "$(openssl rand -hex 32)"
  echo "a new PROXY_TOKEN was made (not shown)"
else
  echo "the PROXY_TOKEN already there is kept (not shown)"
fi
TOKEN="$(sed -n 's/^PROXY_TOKEN=//p' "$CONF" | tail -n1)"
chown -R "$RUN_AS": "$DIR"
chmod 600 "$CONF"
echo "listens on $DOCKER_IP:$PORT (Docker's bridge only)"

say "4. Firewall"
UFW="$(ufw status 2>/dev/null || true)"
if [[ "$UFW" == *"Status: active"* ]]; then
  SUBNETS="$(docker network inspect "${PROJECT}_vamos" --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null || true)"
  FOUND=0
  for subnet in $SUBNETS; do
    [[ "$subnet" == *.* ]] || continue
    ufw allow proto tcp from "$subnet" to "$DOCKER_IP" port "$PORT" comment 'Nahubet scraper to mr-r' >/dev/null
    echo "ufw: $subnet may reach $DOCKER_IP:$PORT"
    FOUND=1
  done
  [[ "$FOUND" -eq 1 ]] || die "Nahubet's network ${PROJECT}_vamos was not found: is Nahubet running?"
else
  echo "ufw is not active: nothing to open (mr-r listens on Docker's bridge only)"
fi

say "5. The service"
cat >"/etc/systemd/system/$SERVICE.service" <<EOF
# Written by Nahubet's infra/scripts/install-mr-r.sh: mr-r, the meribets proxy.
[Unit]
Description=mr-r meribets proxy
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=simple
User=$RUN_AS
WorkingDirectory=$DIR
ExecStart=$(command -v node) $DIR/start.js
Restart=always
RestartSec=5
RestartPreventExitStatus=78
KillMode=mixed
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q "$SERVICE"
systemctl restart "$SERVICE"
STATUS="no answer"
for _ in $(seq 1 36); do
  sleep 5
  BODY="$(curl -s -m 5 -H "X-Proxy-Token: $TOKEN" "http://$DOCKER_IP:$PORT/health" || true)"
  STATUS="$(printf '%s' "$BODY" | node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try {
        const h = JSON.parse(s);
        const why = h.session?.warmupError || h.upstream?.lastError?.message || "";
        console.log(why && h.status !== "ready" ? `${h.status} (${why})` : h.status);
      } catch {
        console.log("no answer");
      }
    });')"
  [[ "$STATUS" == ready* ]] && break
done
echo "mr-r: $STATUS"
if [[ "$STATUS" != ready* ]]; then
  echo "(not ready yet: Nahubet's Service health will show why; its log: journalctl -u $SERVICE -n 50)"
fi
TOP="$(curl -s -m 30 --compressed -H "X-Proxy-Token: $TOKEN" "http://$DOCKER_IP:$PORT/api/top?odds=0&limit=1" |
  node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{try{const t=JSON.parse(s);console.log(`${t.total} matches in its feed${t.stale?" (still ranking)":""}`)}catch{console.log("no feed yet")}})')"
echo "mr-r feed: $TOP"

say "6. Nahubet's env file ($ENV_FILE)"
COPY="$ENV_FILE.before-mr-r-$(date +%Y%m%d-%H%M%S)"
cp -p "$ENV_FILE" "$COPY"
chmod 600 "$COPY"
sed -i '/^SCRAPER_MERIBETS_URL=/d; /^SCRAPER_MERIBETS_TOKEN=/d' "$ENV_FILE"
printf 'SCRAPER_MERIBETS_URL=http://host.docker.internal:%s\nSCRAPER_MERIBETS_TOKEN=%s\n' "$PORT" "$TOKEN" >>"$ENV_FILE"
echo "SCRAPER_MERIBETS_URL=http://host.docker.internal:$PORT"
echo "SCRAPER_MERIBETS_TOKEN=(set, the same as mr-r's; not shown)"
echo "the env file before this change: $COPY"

say "Done. Next: deploy Nahubet (docs/plans/mr-r-board.md), then turn on mr-r on the Feed page when ready."
