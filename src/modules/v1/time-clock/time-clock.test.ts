import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "crypto";
import express from "express";
import { spawn } from "child_process";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { once } from "events";
import { AddressInfo } from "net";

test("integração de terminais, concorrência, pendências e revisão no PostgreSQL", async t => {
  const url = process.env.TIME_CLOCK_TEST_DATABASE_URL;
  assert.ok(url && /_test$/.test(new URL(url).pathname), "Indique uma base descartável *_test com o schema aplicado.");
  process.env.DATABASE_URL = url;
  process.env.TIME_CLOCK_TOKEN = randomUUID();
  const entrada = { mac: "00:00:00:00:11:01", role: "entrada" };
  const saida = { mac: "00:00:00:00:11:02", role: "saida" };
  const ambos = { mac: "00:00:00:00:11:03", role: "ambos" };
  process.env.TIME_CLOCK_TERMINALS = JSON.stringify([entrada, saida, ambos].map(d => ({ ...d, useEmployeeId: true })));
  const { integration, reviews } = await import("./routes");
  const { default: prisma } = await import("@pontalti/lib/prisma");
  const { default: errorHandler } = await import("@pontalti/middlewares/error-handler");
  const employee = await prisma.employees.create({ data: { email: randomUUID() + "@example.test", name: "Teste",
    cpf: randomUUID(), classification: 1, admission: new Date(), phone: "", cel_number: "" } });
  const app = express();
  app.use(express.json());
  app.use("/integration", integration);
  app.use("/admin", (req, res, next) => { Object.assign(req, { user: { id: 99, access_level: "administrator" } }); next(); }, reviews);
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const stamp = Date.now().toString();
  const badge = "00" + stamp;
  const badgeId = String(employee.id);
  const hour = (day: number, h: number) => new Date(Date.UTC(2026, 10, day, h)).toISOString();
  const post = (path, data, token = process.env.TIME_CLOCK_TOKEN) => fetch(base + path, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(data)
  });
  const event = (device, serial, occurredAt, b = badgeId) => ({ ...device, serial: stamp + serial, occurredAt, badge: b });
  const send = async data => {
    const result = await post("/integration/events", data);
    const json = await result.json();
    assert.equal(result.status, 200, JSON.stringify(json));
    return json;
  };
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await prisma.terminalPunch.deleteMany({ where: { serial: { startsWith: stamp } } });
    await prisma.terminalBadge.deleteMany({ where: { employeeId: employee.id } });
    await prisma.workHours.deleteMany({ where: { employee_id: employee.id } });
    await prisma.employees.delete({ where: { id: employee.id } });
    await prisma.$disconnect();
  });
  const first = event(entrada, 1, hour(1, 8));
  assert.equal((await post("/integration/events", first, "wrong")).status, 401);
  assert.equal((await post("/integration/events", { ...first, role: "saida" })).status, 403);
  const [a, b] = await Promise.all([send(first), send(first)]);
  assert.equal(a.id, b.id);
  const second = await send(event(entrada, 2, hour(1, 13)));
  assert.equal(second.issue, "FALTA_SAIDA");
  assert.notEqual((await send(event(saida, 1, hour(1, 17)))).id, a.id);
  const pending = await (await fetch(base + "/admin")).json();
  assert.ok(pending.some(item => item.id === second.id && item.previousEntry === hour(1, 8)));
  const resolvePath = "/admin/" + second.id + "/resolve";
  assert.equal((await post(resolvePath, { time: hour(1, 12), note: "Conferido" })).status, 200);
  assert.equal((await post(resolvePath, { time: hour(1, 11), note: "Conferido" })).status, 409);
  const hours = await prisma.workHours.findMany({ where: { employee_id: employee.id }, orderBy: { clock_in: "asc" } });
  assert.deepEqual(hours.map(h => [h.clock_in.toISOString(), h.clock_out.toISOString()]), [
    [hour(1, 8), hour(1, 12)], [hour(1, 13), hour(1, 17)]
  ]);
  assert.equal((await send(event(ambos, 3, hour(2, 8), badge))).issue, "SEM_VINCULO");
  const unknown = await send(event(ambos, 4, hour(2, 12), badge));
  assert.equal((await post("/admin/" + unknown.id + "/resolve", { employeeId: employee.id })).status, 200);
  assert.equal((await send(event(ambos, 4, hour(2, 12), badge))).issue, null);
  await send(event(entrada, 5, hour(3, 8)));
  const duplicateEntry = await send(event(entrada, 6, hour(3, 13)));
  await send(event(saida, 7, hour(3, 12)));
  assert.equal((await prisma.terminalPunch.findUnique({ where: { id: duplicateEntry.id } })).issue, null);
  await send(event(saida, 8, hour(3, 17)));
  const overnight = await send(event(saida, 9, hour(5, 2)));
  assert.equal(overnight.issue, "FALTA_ENTRADA");
  await send(event(entrada, 10, hour(4, 22)));
  assert.equal((await prisma.terminalPunch.findUnique({ where: { id: overnight.id } })).issue, null);
  await send(event(entrada, 11, hour(6, 8)));
  await send(event(saida, 12, hour(6, 17)));
  await send(event(entrada, 13, hour(6, 13)));
  await send(event(saida, 14, hour(6, 12)));
  const lunch = await prisma.workHours.findMany({ where: { employee_id: employee.id, clock_in: { gte: hour(6, 0) } }, orderBy: { clock_in: "asc" } });
  assert.deepEqual(lunch.map(h => [h.clock_in.toISOString(), h.clock_out?.toISOString()]), [
    [hour(6, 8), hour(6, 12)], [hour(6, 13), hour(6, 17)]
  ]);

  const workHourService = (await import("../employees/work-hours/work-hour-service")).default;
  const manualUser = { id: 999, name: "Funcionário", email: employee.email, access_level: "standard" as const };
  await workHourService.createWorkHour(manualUser, new Date(hour(7, 8)));
  await send(event(saida, 15, hour(7, 12)));
  await send(event(entrada, 16, hour(7, 13)));
  await workHourService.createWorkHour(manualUser, new Date(hour(7, 17)));
  const daily = await workHourService.getWorkHours({ employee_id: employee.id, startDate: new Date(hour(7, 8)), endDate: new Date(hour(7, 17)) });
  assert.equal(daily[0].totalHoras, "8:00");

  await t.test("processo coletor envia duas origens, isola terminal indisponível e retoma após reinício", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pontalti-clock-test-"));
    const now = Date.now();
    let offline = true;
    const sources = [];
    const hardware = [];
    let child: ReturnType<typeof spawn>;
    const sequence = stamp + "99";
    const until = async (condition: () => Promise<boolean>) => {
      const deadline = Date.now() + 12000;
      while (!await condition()) {
        if (Date.now() > deadline) assert.fail("Tempo esgotado aguardando sincronização.");
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    };
    const stop = async () => {
      if (child && child.exitCode == null && child.signalCode == null) {
        const done = once(child, "exit");
        child.kill();
        await done;
      }
    };
    try {
      for (const device of [entrada, saida]) {
        const hw = express();
        hw.get("/ISAPI/System/deviceInfo", (_req, res) => {
          if (offline && device.role === "saida") return res.sendStatus(503);
          res.send("<DeviceInfo><macAddress>" + device.mac + "</macAddress></DeviceInfo>");
        });
        hw.post("/ISAPI/AccessControl/AcsEvent", (_req, res) => res.json({ AcsEvent: { responseStatusStrg: "OK", InfoList: [
          { serialNo: sequence, employeeNoString: badgeId, time: new Date(now - (device.role === "entrada" ? 60000 : 1000)).toISOString(), major: 5, minor: 75 },
          { serialNo: "9", employeeNoString: badgeId, time: new Date(now).toISOString(), major: 3, minor: 112 }
        ] } }));
        const listener = hw.listen(0, "127.0.0.1");
        await once(listener, "listening");
        hardware.push(listener);
        sources.push({ ...device, url: "http://127.0.0.1:" + (listener.address() as AddressInfo).port,
          usernameEnv: "MOCK_DEVICE_USER", passwordEnv: "MOCK_DEVICE_SECRET", eventTypes: ["5:75"] });
      }
      const run = () => spawn(process.execPath, ["-r", "ts-node/register", "src/tasks/hikvision/sync.ts"], {
        env: { ...process.env, DEVICE_ENTRADA: "", DEVICE_SAIDA: "", HIKVISION_DEVICES: JSON.stringify(sources), TIME_CLOCK_API_URL: base + "/integration/events",
          HIKVISION_STATE_DIR: dir, MOCK_DEVICE_USER: "simulado", MOCK_DEVICE_SECRET: "simulado" }, stdio: "ignore"
      });
      child = run();
      await until(async () => await prisma.terminalPunch.count({ where: { serial: sequence } }) === 1);
      await stop();
      offline = false;
      child = run();
      await until(async () => await prisma.terminalPunch.count({ where: { serial: sequence } }) === 2);
      const records = await prisma.terminalPunch.findMany({ where: { serial: sequence } });
      assert.ok(records.every(record => record.issue === null && record.workHourId === records[0].workHourId));
      assert.equal(await prisma.terminalPunch.count({ where: { employeeId: employee.id, serial: "9" } }), 0);
    } finally {
      await stop();
      await Promise.all(hardware.map(listener => new Promise(resolve => listener.close(resolve))));
      await rm(dir, { recursive: true, force: true });
    }
  });
});
