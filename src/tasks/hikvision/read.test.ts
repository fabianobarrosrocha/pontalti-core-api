import { test } from "node:test";
import assert from "node:assert/strict";
import { createWatchPoll, deviceTimestamp, readEvents } from "./read";

test("percorre páginas da mesma consulta e preserva matrícula e horário", async () => {
  const calls = [];
  const events = await readEvents("inicio", "fim", async condition => {
    calls.push(condition);
    const first = calls.length === 1;
    return { AcsEvent: {
      responseStatusStrg: first ? "MORE" : "OK",
      InfoList: [{ serialNo: calls.length, employeeNoString: "0017", major: 5, minor: 75,
        time: "2026-11-26T12:00:00-03:00", pictureURL: "omitida" }]
    } };
  });
  assert.deepEqual(calls.map(c => c.searchResultPosition), [0, 1]);
  assert.equal(calls[0].searchID, calls[1].searchID);
  assert.deepEqual(events[1], { evento: 2, matricula: "0017", horario: "2026-11-26T12:00:00-03:00",
    major: 5, minor: 75, statusPonto: null });
});

test("distingue histórico vazio de resposta inválida ou paginação travada", async () => {
  assert.deepEqual(await readEvents("a", "b", async () => ({ AcsEvent: { responseStatusStrg: "NO MATCH" } })), []);
  for (const page of [{}, { AcsEvent: { responseStatusStrg: "MORE" } }]) {
    await assert.rejects(readEvents("a", "b", async () => page));
  }
});

test("relê uma jornada simulada após interrupção entre as batidas", async () => {
  const hours = ["08:00", "12:00", "13:00", "17:00"];
  const history = hours.map((hour, index) => ({
    serialNo: index + 1,
    employeeNoString: "0017",
    time: `2026-11-26T${hour}:00-03:00`,
    major: 5,
    minor: 75
  }));
  const simulateHistory = async ({ startTime, endTime }: Record<string, unknown>) => ({
    AcsEvent: {
      responseStatusStrg: "OK",
      InfoList: history.filter(row => row.time >= String(startTime) && row.time <= String(endTime))
    }
  });
  const start = "2026-11-26T07:55:00-03:00";
  const beforeStop = await readEvents(start, history[0].time, simulateHistory);
  const afterRestart = await readEvents(start, history[3].time, simulateHistory);
  assert.deepEqual(beforeStop.map(row => row.evento), [1]);
  assert.deepEqual(afterRestart[0], beforeStop[0]);
  assert.deepEqual(afterRestart.map(row => [row.evento, row.horario, row.matricula]),
    history.map(row => [row.serialNo, row.time, row.employeeNoString]));
});

test("envia o instante com segundos inteiros e deslocamento explícito ao firmware", () => {
  const instant = Date.parse("2026-11-26T13:14:15.678Z");
  const value = deviceTimestamp(instant);
  assert.match(value, /T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  assert.equal(Date.parse(value), instant - 678);
});

test("watch recupera evento 56 segundos atrasado e exibe uma única vez", async () => {
  const now = Date.parse("2026-11-26T17:30:00-03:00");
  const time = now - 56000;
  let registered = false;
  const poll = createWatchPoll(async ({ startTime, endTime }) => {
    const visible = registered && time >= Date.parse(String(startTime)) && time <= Date.parse(String(endTime));
    return { AcsEvent: { responseStatusStrg: "OK", InfoList: visible
      ? [{ serialNo: 255, time: deviceTimestamp(time), major: 5, minor: 162 }] : [] } };
  }, 15 * 60000);
  assert.deepEqual(await poll(now), []);
  registered = true;
  assert.deepEqual((await poll(now + 5000)).map(row => row.evento), [255]);
  assert.deepEqual(await poll(now + 10000), []);
});

import { checkIdentity } from "./terminals";
import { terminals } from "../../modules/v1/time-clock/config";

test("MAC obrigatório, único e conferido com a interface física", () => {
  const config = [{ mac: "aa-bb-cc-dd-ee-ff", role: "ambos" }];
  const [device] = terminals(JSON.stringify(config));
  assert.equal(device.mac, "AA:BB:CC:DD:EE:FF");
  checkIdentity("<macAddress>aa:bb:cc:dd:ee:ff</macAddress>", device.mac);
  assert.throws(() => checkIdentity("<macAddress>aa:bb:cc:dd:ee:11</macAddress>", device.mac));
  assert.throws(() => terminals(JSON.stringify([...config, ...config])));
  assert.throws(() => terminals('[{"role":"ambos"}]'));
});

import { directionDevices } from "../../modules/v1/time-clock/config";
import { discoveredUrl } from "./discovery";

test("atribui a direção pelos MACs, consultando o aparelho compartilhado apenas uma vez", () => {
  const a = "00:11:22:33:44:55", b = "00:11:22:33:44:66", c = "00:11:22:33:44:77";
  assert.deepEqual(directionDevices({ DEVICE_ENTRADA: a + "," + b, DEVICE_SAIDA: b.replace(/:/g, "-") + "," + c }), [
    { mac: a, role: "entrada" }, { mac: b, role: "ambos" }, { mac: c, role: "saida" }
  ]);
});

test("localiza o mesmo MAC em novo endereço e ignora respostas de outros terminais", () => {
  const mac = "00:11:22:33:44:55";
  for (const ip of ["192.168.1.30", "192.168.1.49"]) {
    const xml = "<ProbeMatch><MAC>" + mac + "</MAC><IPv4Address>" + ip + "</IPv4Address></ProbeMatch>";
    assert.equal(discoveredUrl(xml, ip, mac)?.hostname, ip);
    assert.equal(discoveredUrl(xml, ip, "00:11:22:33:44:66"), undefined);
  }
});

import { configuredDevices } from "./terminals";

test("seleciona o par de credenciais pela direção e usa entrada para um MAC compartilhado", () => {
  const env = {
    DEVICE_ENTRADA: "AA:BB:CC:DD:EE:01",
    DEVICE_SAIDA: "AA:BB:CC:DD:EE:02",
    USERNAME_ENTRADA: "user-in", PASSWORD_ENTRADA: "in",
    USERNAME_SAIDA: "user-out", PASSWORD_SAIDA: "out"
  };
  const pairs = configuredDevices(env).map(d => [d.usernameEnv, d.passwordEnv]);
  assert.deepEqual(pairs, [["USERNAME_ENTRADA", "PASSWORD_ENTRADA"], ["USERNAME_SAIDA", "PASSWORD_SAIDA"]]);
  const shared = configuredDevices({ ...env, DEVICE_SAIDA: env.DEVICE_ENTRADA });
  assert.equal(shared.length, 1);
  assert.equal(shared[0].usernameEnv, "USERNAME_ENTRADA");
  assert.throws(() => configuredDevices({ ...env, PASSWORD_SAIDA: "" }), /PASSWORD_SAIDA/);
});

import { deviceClient } from "./read";
import { createServer } from "http";
import { AddressInfo } from "net";
import { once } from "events";

test("boot antes do terminal, troca de IP em execução e nova descoberta após reinício", async () => {
  const device = { mac: "00:11:22:33:44:55", role: "entrada" as const, usernameEnv: "CLOCK_BOOT_TEST_USER", passwordEnv: "CLOCK_BOOT_TEST_PASSWORD" };
  process.env.CLOCK_BOOT_TEST_USER = "teste";
  process.env.CLOCK_BOOT_TEST_PASSWORD = "teste";
  const server = createServer((_req, res) => res.end("<macAddress>" + device.mac + "</macAddress>"));
  let address: URL;
  const locate = async (mac: string) => {
    assert.equal(mac, device.mac);
    if (!address) throw new Error("Terminal offline");
    return address;
  };
  const listen = async (ip: string) => {
    server.listen(0, ip);
    await once(server, "listening");
    address = new URL("http://" + ip + ":" + (server.address() as AddressInfo).port);
  };
  const close = () => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  try {
    const client = deviceClient(device, locate);
    await assert.rejects(client.verify(), /offline/);
    await listen("127.0.0.1");
    await client.verify();
    await close();
    // localhost também funciona no macOS sem criar um alias de loopback.
    await listen("127.0.0.1");
    address.hostname = "localhost";
    await client.verify();
    await deviceClient(device, locate).verify();
  } finally {
    if (server.listening) await close();
    delete process.env.CLOCK_BOOT_TEST_USER;
    delete process.env.CLOCK_BOOT_TEST_PASSWORD;
  }
});

test("endereço HTTPS por MAC funciona com entrada e saída e mantém descoberta para os demais", () => {
  const config = { DEVICE_ENTRADA: "AA:BB:CC:DD:EE:01", DEVICE_SAIDA: "AA:BB:CC:DD:EE:02",
    HIKVISION_BASE_URL_AABBCCDDEE01: "https://192.0.2.1" };
  const devices = configuredDevices(config);
  assert.equal(devices[0].url, config.HIKVISION_BASE_URL_AABBCCDDEE01);
  assert.equal(devices[1].url, undefined);
  assert.throws(() => configuredDevices({ ...config, HIKVISION_BASE_URL_AABBCCDDEE01: "http://192.0.2.1" }), /HTTPS/);
});
