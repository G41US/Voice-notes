#!/usr/bin/env bash
# One-time setup on an Oracle Cloud Ubuntu VM. Run: curl -fsSL https://raw.githubusercontent.com/G41US/Voice-notes/main/server/install.sh | bash
set -euo pipefail
APP=/opt/voice-notes
IP=$(curl -fsS https://api.ipify.org)
HOST="$(echo "$IP" | tr . -).sslip.io"

sudo apt-get update -y
sudo apt-get install -y curl git debian-keyring debian-archive-keyring apt-transport-https iptables-persistent
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
sudo apt-get update -y && sudo apt-get install -y caddy

# Oracle's Ubuntu image blocks 80/443 in iptables even when the security list allows them
sudo iptables -I INPUT -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save

sudo rm -rf /tmp/vn && git clone --depth 1 https://github.com/G41US/Voice-notes /tmp/vn
sudo mkdir -p $APP && sudo cp /tmp/vn/server/server.mjs /tmp/vn/server/package.json $APP/
sudo chown -R "$USER" $APP && (cd $APP && npm install --omit=dev)

KEY_FILE=$APP/.api_key
[ -f $KEY_FILE ] || openssl rand -hex 16 > $KEY_FILE
KEY=$(cat $KEY_FILE)

sudo tee /etc/systemd/system/voice-notes.service >/dev/null <<UNIT
[Unit]
Description=Voice Notes WhatsApp sender
After=network-online.target
[Service]
User=$USER
WorkingDirectory=$APP
Environment=API_KEY=$KEY
ExecStart=/usr/bin/node $APP/server.mjs
Restart=always
[Install]
WantedBy=multi-user.target
UNIT

echo "$HOST {
  reverse_proxy 127.0.0.1:3000
}" | sudo tee /etc/caddy/Caddyfile >/dev/null

sudo systemctl daemon-reload
sudo systemctl enable --now voice-notes
sudo systemctl restart caddy

echo
echo "================ DONE ================"
echo "Server URL: https://$HOST"
echo "Server key: $KEY"
echo "Paste both into the Voice Note page settings."
