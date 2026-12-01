import { createSocket } from "dgram";
import { randomUUID } from "crypto";
import { isIPv4 } from "net";
import { normalizeMac } from "../../modules/v1/time-clock/config";

export function discoveredUrl(xml: string, source: string, expected: string) {
  if (!/<ProbeMatch\b/i.test(xml) || !isIPv4(source)) return;
  const mac = xml.match(/<MAC>([0-9a-f:-]{12,17})<\/MAC>/i)?.[1];
  if (!mac || !/^(?:[0-9a-f]{2}[:-]?){5}[0-9a-f]{2}$/i.test(mac) || normalizeMac(mac) !== expected) return;
  const ip = xml.match(/<IPv4Address>([^<]+)<\/IPv4Address>/i)?.[1];
  if (ip !== source) return;
  const port = Number(xml.match(/<HTTPSPort>(\d+)<\/HTTPSPort>/i)?.[1] ?? 443);
  if (port < 1 || port > 65535) return;
  return new URL("https://" + ip + ":" + port);
}

export function discover(mac: string): Promise<URL> {
  return new Promise((resolve, reject) => {
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    const group = "239.255.255.250";
    const port = 37020;
    let finished = false;
    const finish = (error?: Error, url?: URL) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      socket.removeAllListeners();
      socket.close();
      if (error) reject(error);
      else resolve(url);
    };
    const timeout = setTimeout(() => finish(new Error("Terminal " + mac + " não localizado via SADP na rede local.")), 3500);
    socket.once("error", finish);
    socket.on("message", (message, remote) => {
      const url = discoveredUrl(message.toString(), remote.address, mac);
      if (url) finish(undefined, url);
    });
    socket.bind(port, () => {
      try {
        socket.addMembership(group);
        socket.setMulticastTTL(1);
        socket.send("<Probe><Uuid>" + randomUUID() + "</Uuid><Types>inquiry</Types></Probe>", port, group);
      } catch (e) { finish(e); }
    });
  });
}
