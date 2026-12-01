import { config } from "dotenv";
import { mkdir, open, readFile, rename, writeFile } from "fs/promises";
import path from "path";
import { deviceClient, deviceTimestamp, readEvents } from "./read";
import { configuredDevices, Device } from "./terminals";

async function saveCheckpoint(file: string, until: number, lastSuccess?: number) {
  const temporary = file + "." + process.pid + ".tmp";
  const handle = await open(temporary, "w", 0o600);
  try {
    await handle.writeFile(JSON.stringify({ until, lastSuccess }));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
  // Persistir também a troca do nome no volume após uma queda de energia.
  if (process.platform !== "win32") {
    const directory = await open(path.dirname(file), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  }
}

async function synchronize(device: Device, endpoint: URL, token: string, directory: string, window: number) {
  const { readPage, verify } = deviceClient(device);
  const state = path.join(directory, device.mac.replace(/:/g, "") + ".json");
  let cursor: number;
  try {
    cursor = JSON.parse(await readFile(state, "utf8")).until;
    if (!Number.isFinite(cursor) || cursor <= 0) throw new Error("Checkpoint inválido.");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    cursor = Date.now();
    await saveCheckpoint(state, cursor);
  }
  const seen = new Map<string, number>();
  let retryMs = 5000;
  while (true) {
    try {
      // Após queda de energia o relógio do host pode aguardar sincronização da rede.
      if (Date.now() < cursor) throw new Error("Aguardando relógio do host alcançar a última sincronização.");
      await verify();
      const end = Math.min(Date.now(), cursor + 3600000);
      const start = cursor - window;
      const rows = await readEvents(deviceTimestamp(start), deviceTimestamp(end), readPage);
      rows.sort((a, b) => Date.parse(a.horario) - Date.parse(b.horario) || Number(a.evento) - Number(b.evento));
      for (const row of rows) {
        if (!device.eventTypes.includes(row.major + ":" + row.minor) || !row.matricula) continue;
        if (row.evento == null) throw new Error("Marcação sem identificador do evento.");
        const serial = String(row.evento);
        const identity = JSON.stringify([serial, row.horario, row.matricula]);
        if (seen.has(identity)) continue;
        const result = await fetch(endpoint, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
          headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: JSON.stringify({ mac: device.mac, role: device.role, serial, badge: String(row.matricula), occurredAt: row.horario })
        });
        if (!result.ok) throw new Error("API de ponto retornou HTTP " + result.status);
        const ack = await result.json();
        if (!Number.isInteger(ack.id)) throw new Error("Resposta da API sem confirmação.");
        seen.set(identity, Date.parse(row.horario));
      }
      await saveCheckpoint(state, end, Date.now());
      cursor = end;
      seen.forEach((at, key) => { if (at < end - window - 1000) seen.delete(key); });
      retryMs = 5000;
      if (Date.now() - end > 3600000) continue;
    } catch (err) {
      console.error(device.mac, err.message);
      if (/Consulta ISAPI retornou HTTP (401|403)/.test(err.message)) {
        console.error(device.mac, "Coleta suspensa. Confira a credencial do terminal e reinicie o coletor.");
        return;
      }
      retryMs = Math.min(retryMs * 2, 60000);
    }
    await new Promise(resolve => setTimeout(resolve, retryMs));
  }
}

async function main() {
  config({ path: ".env.hikvision" });
  const devices = configuredDevices();
  const api = new URL(process.env.TIME_CLOCK_API_URL);
  if (api.protocol !== "https:" && !(api.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname))) {
    throw new Error("A API remota requer HTTPS.");
  }
  const token = process.env.TIME_CLOCK_TOKEN;
  if (!token || token.length < 32) throw new Error("Configure TIME_CLOCK_TOKEN.");
  const minutes = Number(process.env.HIKVISION_LOOKBACK_MINUTES ?? 15);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Error("Janela inválida.");
  for (const device of devices) {
    if (!Array.isArray(device.eventTypes) || !device.eventTypes.length || !device.eventTypes.every(type => /^\d+:\d+$/.test(type))) {
      throw new Error("Configure eventTypes com os códigos de batida confirmados na bancada: " + device.mac);
    }
    deviceClient(device);
  }
  const directory = process.env.HIKVISION_STATE_DIR || ".hikvision-state";
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (process.env.PONTALTI_HIKVISION_READY_FILE) {
    await writeFile(process.env.PONTALTI_HIKVISION_READY_FILE, "", { flag: "wx", mode: 0o600 });
  }
  await Promise.all(devices.map(device => synchronize(device, api, token, directory, minutes * 60000)));
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
