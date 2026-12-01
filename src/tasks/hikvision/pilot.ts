// Bancada local persistente. Cada modo tem banco, credenciais e checkpoint próprios.
import { randomBytes } from "crypto";
import { execFileSync, spawn, ChildProcess } from "child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { AddressInfo, createServer } from "net";
import path from "path";
import express from "express";
import { parse } from "dotenv";
import bcrypt from "bcrypt";
import { PrismaClient } from "@prisma/client";
import { configuredDevices } from "./terminals";

const physical = process.argv[2] === "--physical";
const mode = physical ? "fisico" : "simulado";
const apiRoot = path.resolve(__dirname, "../../..");
const panelRoot = path.resolve(apiRoot, "../factory-control");
const state = path.join(apiRoot, ".hikvision-pilot", mode);
const apiPort = physical ? 3321 : 3311;
const panelPort = apiPort - 1;
const apiUrl = "http://127.0.0.1:" + apiPort + "/api/v1";
const panelUrl = "http://127.0.0.1:" + panelPort;
const children: ChildProcess[] = [];
const servers: ReturnType<typeof createServer>[] = [];
let stopping = false;

function stop(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  for (const server of servers) server.close();
  process.exitCode = code;
}

function start(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn(command, args, { cwd, env, stdio: ["ignore", "inherit", "inherit"] });
  children.push(child);
  child.on("error", err => { console.error(err.message); stop(1); });
  child.on("exit", code => { if (!stopping) { console.error("Processo de bancada encerrado:", args[0], code); stop(1); } });
}

async function simulate(mac: string, role: string, origin: Date, badge: string) {
  const app = express();
  app.use(express.json());
  app.get("/ISAPI/System/deviceInfo", (_req, res) => res.send("<DeviceInfo><macAddress>" + mac + "</macAddress></DeviceInfo>"));
  app.post("/ISAPI/AccessControl/AcsEvent", (req, res) => {
    if (!req.get("Authorization")) {
      res.set("WWW-Authenticate", 'Digest realm="piloto", nonce="local", algorithm=MD5, qop="auth"');
      return res.sendStatus(401);
    }
    const { startTime, endTime, searchResultPosition, maxResults } = req.body.AcsEventCond;
    // Duas entradas e uma saída real no cenário. Os eventos técnicos testam o descarte.
    const cases = role === "entrada" ? [[1, 0, 75], [2, 4, 162], [3, 5, 75]] : [[1, 9, 75], [2, 9, 22]];
    const history = cases.map(([serialNo, hours, minor]) => ({
      serialNo, time: new Date(+origin + hours * 3600000).toISOString(), employeeNoString: minor === 75 ? badge : undefined,
      major: 5, minor
    })).filter(event => Date.parse(event.time) >= Date.parse(startTime) && Date.parse(event.time) <= Date.parse(endTime));
    const page = history.slice(searchResultPosition, searchResultPosition + maxResults);
    res.json({ AcsEvent: { responseStatusStrg: "OK", InfoList: page } });
  });
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
  return { mac, role, url: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    usernameEnv: "PILOT_USER", passwordEnv: "PILOT_PASSWORD", eventTypes: ["5:75"] };
}

async function main() {
  if (process.argv.slice(2).some(arg => arg !== "--physical")) throw new Error("Use --physical para conectar o terminal real.");
  for (const port of [apiPort, panelPort]) {
    const probe = createServer();
    await new Promise<void>((resolve, reject) => probe.once("error", reject).listen(port, "127.0.0.1", () => probe.close(() => resolve())));
  }
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const envFile = path.join(state, "acesso.env");
  if (!existsSync(envFile)) {
    const values = ["PILOT_DB_PASSWORD", "TIME_CLOCK_TOKEN", "PRIVATE_KEY", "AUTH_SECRET", "PILOT_ADMIN_PASSWORD"]
      .map(key => key + "=" + randomBytes(24).toString("hex"));
    writeFileSync(envFile, values.join("\n") + "\n", { mode: 0o600, flag: "wx" });
  }
  const secrets = parse(readFileSync(envFile));
  const loginFile = path.join(state, "login.txt");
  writeFileSync(loginFile, "Login: rh@piloto.test\nSenha: " + secrets.PILOT_ADMIN_PASSWORD + "\n", { mode: 0o600 });
  const compose = ["compose", "-f", path.join(apiRoot, "infra/hikvision-pilot/compose.yml"), "-p", "pontalti-ponto-" + mode];
  const dockerEnv = { ...process.env, PILOT_DB_PASSWORD: secrets.PILOT_DB_PASSWORD };
  execFileSync("docker", [...compose, "up", "-d", "--wait"], { env: dockerEnv, stdio: "inherit" });
  const binding = execFileSync("docker", [...compose, "port", "db", "5432"], { env: dockerEnv, encoding: "utf8" }).trim();
  if (!/^127\.0\.0\.1:\d+$/.test(binding)) throw new Error("Porta de banco inesperada.");
  const databaseUrl = "postgresql://pilot:" + secrets.PILOT_DB_PASSWORD + "@" + binding + "/pontalti_clock_test";
  const apiEnv = { ...process.env, DATABASE_URL: databaseUrl, PRIVATE_KEY: secrets.PRIVATE_KEY, TIME_CLOCK_TOKEN: secrets.TIME_CLOCK_TOKEN,
    DOTENV_CONFIG_PATH: "/dev/null", PORT: String(apiPort), API_BIND_HOST: "127.0.0.1", CORA_PAYROLL_WORKER_ENABLED: "false",
    CORA_CUSTOMER_DEPOSIT_WORKER_ENABLED: "false", DEVICE_ENTRADA: "", DEVICE_SAIDA: "", TIME_CLOCK_USE_EMPLOYEE_ID: "false",
    TIME_CLOCK_TERMINALS: "" };
  execFileSync(path.join(apiRoot, "node_modules/.bin/prisma"), ["db", "push", "--skip-generate"], { cwd: apiRoot, env: apiEnv, stdio: "inherit" });
  const db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const syncEnv = { ...process.env, TIME_CLOCK_TOKEN: secrets.TIME_CLOCK_TOKEN, TIME_CLOCK_API_URL: apiUrl + "/integrations/time-clock/events",
    HIKVISION_STATE_DIR: path.join(state, "checkpoint") };
  try {
    const password = await bcrypt.hash(secrets.PILOT_ADMIN_PASSWORD, 10);
    await db.users.upsert({ where: { email: "rh@piloto.test" }, update: { password }, create: {
      email: "rh@piloto.test", name: "RH de teste", access_level: "administrator", password
    } });
    const employee = await db.employees.upsert({ where: { email: "funcionario@piloto.test" }, update: {}, create: {
      email: "funcionario@piloto.test", name: "Funcionário de bancada", cpf: "00000000000",
      cel_number: "", phone: "", classification: 1, admission: new Date()
    } });
    if (physical) {
      const devices = configuredDevices({ ...parse(readFileSync(path.join(apiRoot, ".env.hikvision"))), ...process.env });
      apiEnv.TIME_CLOCK_TERMINALS = JSON.stringify(devices.map(({ mac, role }) => ({ mac, role })));
    } else {
      const origin = new Date(+employee.created_at - 9 * 3600000 - 2000);
      const devices = await Promise.all([simulate("02:00:00:00:00:01", "entrada", origin, "0017"),
        simulate("02:00:00:00:00:02", "saida", origin, "0017")]);
      for (const { mac } of devices) await db.terminalBadge.upsert({ where: { mac_badge: { mac, badge: "0017" } },
        update: {}, create: { mac, badge: "0017", employeeId: employee.id } });
      apiEnv.TIME_CLOCK_TERMINALS = JSON.stringify(devices.map(({ mac, role }) => ({ mac, role })));
      Object.assign(syncEnv, { DEVICE_ENTRADA: "", DEVICE_SAIDA: "", HIKVISION_DEVICES: JSON.stringify(devices),
        HIKVISION_LOOKBACK_MINUTES: "1440", PILOT_USER: "piloto", PILOT_PASSWORD: "simulado" });
    }
  } finally { await db.$disconnect(); }
  const ts = path.join(apiRoot, "node_modules/ts-node/dist/bin.js");
  start(process.execPath, [ts, "index.ts"], apiRoot, apiEnv);
  const next = path.join(panelRoot, "node_modules/next/dist/bin/next");
  const panelEnv = { ...process.env, CORE_API_URL: apiUrl, AUTH_URL: panelUrl, AUTH_TRUST_HOST: "true", AUTH_SECRET: secrets.AUTH_SECRET };
  if (!existsSync(path.join(panelRoot, ".next/BUILD_ID"))) execFileSync(process.execPath, [next, "build"], { cwd: panelRoot, env: panelEnv, stdio: "inherit" });
  start(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", String(panelPort)], panelRoot, panelEnv);
  const deadline = Date.now() + 30000;
  while (!stopping) {
    try {
      if ((await fetch(apiUrl + "/time-clock/reviews", { signal: AbortSignal.timeout(1000) })).status === 401) break;
    } catch { /* A API ainda está iniciando. */ }
    if (Date.now() >= deadline) throw new Error("API de bancada não respondeu a tempo.");
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  if (stopping) return;
  start(process.execPath, [ts, "src/tasks/hikvision/sync.ts"], apiRoot, syncEnv);
  console.log("Painel", mode, panelUrl + "/time-adjustment", "| Acesso local:", loginFile);
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
main().catch(err => { console.error(err.message); stop(1); });
