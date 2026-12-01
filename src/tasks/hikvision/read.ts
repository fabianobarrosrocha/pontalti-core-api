// Leitor de bancada. A classificação das batidas depende da amostra do terminal.
import { execFile } from "child_process";
import { randomUUID } from "crypto";
import { config } from "dotenv";

import { discover } from "./discovery";
import { configuredDevices, checkIdentity, Device } from "./terminals";

export type PageReader = (condition: Record<string, unknown>) => Promise<any>;

export async function readEvents(start: string, end: string, readPage: PageReader) {
  const searchID = randomUUID();
  const events = [];
  let position = 0;
  while (true) {
    const body = await readPage({
      searchID, searchResultPosition: position, maxResults: 30,
      major: 0, minor: 0, startTime: start, endTime: end, picEnable: false
    });
    const page = body?.AcsEvent;
    const rows = page?.InfoList ?? [];
    if (!Array.isArray(rows) || !["OK", "MORE", "NO MATCH"].includes(page?.responseStatusStrg)) {
      throw new Error("Resposta inesperada na pesquisa de eventos ISAPI.");
    }
    for (const row of rows) {
      if (!row || typeof row.time !== "string" || row.major == null || row.minor == null) {
        throw new Error("Evento sem horário ou classificação. Conferir o formato do firmware.");
      }
      events.push({
        evento: row.serialNo ?? null,
        matricula: row.employeeNoString ?? row.employeeNo ?? null,
        horario: row.time, major: row.major, minor: row.minor,
        statusPonto: row.attendanceStatus ?? null
      });
    }
    if (page.responseStatusStrg !== "MORE") return events;
    if (!rows.length || page.searchResultPosition != null && page.searchResultPosition !== position) {
      throw new Error("Paginação inconsistente na resposta do terminal.");
    }
    position += rows.length;
    if (position > 150000) throw new Error("Consulta excedeu a capacidade do terminal.");
  }
}

export function deviceClient(device: Device, locate = discover) {
  let base = device.url ? new URL(device.url) : undefined;
  const user = process.env[device.usernameEnv];
  const pass = process.env[device.passwordEnv];
  if ((base && (!["http:", "https:"].includes(base.protocol) || base.username || base.password)) ||
      !user || !pass || user.includes(":") || /[\x00-\x1f\x7f]/.test(user + pass)) {
    throw new Error("Confira a URL e as credenciais do terminal.");
  }
  const pin = device.pinEnv ? process.env[device.pinEnv] : undefined;
  if (pin && ((base && base.protocol !== "https:") || !/^sha256\/\/[A-Za-z0-9+/]{43}=$/.test(pin))) {
    throw new Error("HIKVISION_PUBLIC_KEY_PIN exige HTTPS e uma chave sha256// válida.");
  }
  // Em terminais com certificado próprio, autenticar o servidor pela chave conferida.
  const tlsArgs = pin ? ["--insecure", "--pinnedpubkey", pin] : [];

  // O segredo entra pelo stdin do curl, sem aparecer na lista de processos.
  const credential = (user + ":" + pass).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const request = (path: string, payload: string[]) => new Promise<string>((resolve, reject) => {
    const args = ["-q", ...tlsArgs, "--silent", "--digest", "--config", "-", "--max-time", "20",
      ...payload,
      "--write-out", "\n%{http_code}", new URL(path, base).href];
    const child = execFile("curl", args, { maxBuffer: 4 * 1024 * 1024 }, (error, output) => {
      if (error?.code === 60) return reject(new Error("TLS: certificado do terminal não passou na validação do curl (60)."));
      if (error?.code === 90) return reject(new Error("TLS: a chave pública do terminal difere da chave configurada (90)."));
      if (error) return reject(new Error("Falha na conexão com o terminal (curl " + error.code + ")."));
      const split = output.lastIndexOf("\n");
      const status = output.slice(split + 1);
      if (status !== "200") {
        let details = "";
        try {
          const response = JSON.parse(output.slice(0, split));
          details = [response.subStatusCode, response.errorMsg].filter(Boolean).join(" - ");
        } catch { /* Alguns firmwares respondem sem JSON. */ }
        return reject(new Error("Consulta ISAPI retornou HTTP " + status + (details ? ": " + details : "")));
      }
      resolve(output.slice(0, split));
    });
    child.stdin.on("error", () => {}); // O callback de execFile reporta a falha do processo.
    child.stdin.end('user = "' + credential + '"\n');
  });
  const readPage: PageReader = async condition => JSON.parse(await request("/ISAPI/AccessControl/AcsEvent?format=json",
    ["--header", "Content-Type: application/json", "--data-binary", JSON.stringify({ AcsEventCond: condition })]));
  const verify = async () => {
    if (!base) base = await locate(device.mac);
    try {
      checkIdentity(await request("/ISAPI/System/deviceInfo", []), device.mac);
    } catch (error) {
      if (device.url) throw error;
      const previous = base;
      base = undefined;
      const current = await locate(device.mac);
      if (current.href === previous.href) throw error;
      base = current;
      checkIdentity(await request("/ISAPI/System/deviceInfo", []), device.mac);
    }
  };
  return { readPage, verify };
}

export function deviceTimestamp(milliseconds: number) {
  const date = new Date(milliseconds);
  const offset = -date.getTimezoneOffset();
  const local = new Date(milliseconds + offset * 60000).toISOString().slice(0, 19);
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0");
  const minutes = String(Math.abs(offset) % 60).padStart(2, "0");
  return local + (offset >= 0 ? "+" : "-") + hours + ":" + minutes;
}

export function createWatchPoll(reader: PageReader, lookbackMs: number) {
  const seen = new Map<string, number>();
  let lastEnd: number;
  return async (end: number) => {
    // Reconsultar a janela inteira tolera relógio atrasado e eventos indexados depois.
    const start = Math.min(lastEnd ?? end, end) - lookbackMs;
    const rows = await readEvents(deviceTimestamp(start), deviceTimestamp(end), reader);
    const fresh = rows.filter(row => {
      const key = row.evento == null ? JSON.stringify(row) : String(row.evento);
      if (seen.has(key)) return false;
      seen.set(key, Date.parse(row.horario) || end);
      return true;
    });
    const cutoff = Math.floor((end - lookbackMs) / 1000) * 1000;
    seen.forEach((time, key) => { if (time < cutoff) seen.delete(key); });
    lastEnd = end;
    return fresh;
  };
}

async function main() {
  config({ path: ".env.hikvision" });
  const args = process.argv.slice(2);
  if (args.length && args[0] !== "--watch" || args.length > 1) throw new Error("Opção aceita: --watch");
  const devices = configuredDevices();
  const minutes = Number(process.env.HIKVISION_LOOKBACK_MINUTES ?? 15);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Error("Janela inválida: use 1 a 1440 minutos.");
  const lookbackMs = minutes * 60000;
  const run = async (device: Device) => {
    const { readPage: reader, verify } = deviceClient(device);
    const print = row => console.log(JSON.stringify({ mac: device.mac, papel: device.role, ...row }));
    if (!args.includes("--watch")) {
      await verify();
      const end = Date.now();
      const rows = await readEvents(deviceTimestamp(end - lookbackMs), deviceTimestamp(end), reader);
      for (const row of rows) print(row);
      console.error(rows.length + " evento(s) consultado(s).");
      return;
    }
    const poll = createWatchPoll(reader, lookbackMs);
    while (true) {
      try {
        await verify();
        for (const row of await poll(Date.now())) print(row);
      } catch (error) {
        console.error(device.mac, error.message);
        if (/Consulta ISAPI retornou HTTP (401|403)/.test(error.message)) return;
      }
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  };
  await Promise.all(devices.map(run));
}

if (require.main === module) main().catch(error => {
  console.error(error instanceof TypeError ? "Confira HIKVISION_BASE_URL." : error.message);
  process.exitCode = 1;
});
