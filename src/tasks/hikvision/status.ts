import { config } from "dotenv";
import { readFile } from "fs/promises";
import path from "path";
import { normalizeMac } from "../../modules/v1/time-clock/config";
import { configuredDevices } from "./terminals";

async function main() {
  config({ path: ".env.hikvision" });
  const mode = process.argv[2];
  if (mode && !["--simulado", "--fisico"].includes(mode)) throw new Error("Use --simulado ou --fisico para a bancada.");
  const directory = mode ? path.join(".hikvision-pilot", mode.slice(2), "checkpoint") : process.env.HIKVISION_STATE_DIR || ".hikvision-state";
  const macs = mode === "--simulado" ? ["02:00:00:00:00:01", "02:00:00:00:00:02"] : configuredDevices().map(device => device.mac);
  for (const mac of macs) {
    const file = path.join(directory, normalizeMac(mac).replace(/:/g, "") + ".json");
    try {
      const state = JSON.parse(await readFile(file, "utf8"));
      if (!Number.isFinite(state.lastSuccess)) throw new Error("primeira consulta ainda não confirmada");
      const age = Math.round((Date.now() - state.lastSuccess) / 1000);
      console.log(mac, "última consulta confirmada há", age, "s; histórico lido até", new Date(state.until).toISOString());
      if (age > 120) process.exitCode = 1;
    } catch (err) {
      console.error(mac, err.code === "ENOENT" ? "sem checkpoint" : err.message);
      process.exitCode = 1;
    }
  }
}
main().catch(err => { console.error(err.message); process.exitCode = 1; });
