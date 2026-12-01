#!/usr/bin/env bash
# Executar na conta que já administra o PM2 da fábrica.
set -euo pipefail
cd "$(dirname "$0")/.."

[[ "$(uname -s)" == Linux && -d /run/systemd/system ]] || {
  echo "Execute no servidor Linux da fábrica com systemd." >&2
  exit 1
}
[[ "$(id -u)" != 0 ]] || { echo "Use a conta do coletor; sudo será usado apenas para habilitar o boot." >&2; exit 1; }
command -v pm2 >/dev/null || { echo "PM2 precisa estar instalado na conta do coletor." >&2; exit 1; }

# Validar a configuração sem depender de uma resposta da rede.
node -r ts-node/register - <<'JS'
require("dotenv").config({ path: ".env.hikvision" });
const { configuredDevices } = require("./src/tasks/hikvision/terminals");
const { deviceClient } = require("./src/tasks/hikvision/read");
const devices = configuredDevices();
for (const device of devices) {
  if (device.url) throw Error("Configure DEVICE_ENTRADA e DEVICE_SAIDA para descoberta automática por MAC.");
  deviceClient(device);
  if (!device.eventTypes?.length || !device.eventTypes.every(t => /^\d+:\d+$/.test(t))) throw Error("Confira HIKVISION_EVENT_TYPES.");
}
const url = new URL(process.env.TIME_CLOCK_API_URL);
if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname))) throw Error("Use uma URL segura para a API.");
if ((process.env.TIME_CLOCK_TOKEN || "").length < 32) throw Error("Configure TIME_CLOCK_TOKEN.");
JS

collector_user="$(id -un)"
pm2_binary="$(command -v pm2)"
if command -v mise >/dev/null && [[ "$pm2_binary" == */shims/* ]]; then
  pm2_binary="$(mise which pm2)"
fi
node_dir="$(dirname "$(node -p 'process.execPath')")"
sudo env "PATH=$node_dir:$PATH" "$pm2_binary" startup systemd -u "$collector_user" --hp "$HOME"
"$pm2_binary" startOrRestart ecosystem.hikvision.config.js
"$pm2_binary" save
systemctl is-enabled "pm2-$collector_user.service"
echo "Inicialização do PM2 habilitada. Confira o coletor com npm run hikvision:status."
