import { directionDevices, normalizeMac, Terminal, terminals } from "../../modules/v1/time-clock/config";

export type Device = Terminal & {
  url?: string; usernameEnv: string; passwordEnv: string; pinEnv?: string;
  eventTypes?: string[];
};

export function configuredDevices(env: NodeJS.ProcessEnv = process.env): Device[] {
  const byDirection = directionDevices(env);
  if (byDirection.length) {
    return byDirection.map(device => {
      const variable = (name: string) => {
        const override = name + "_" + device.mac.replace(/:/g, "");
        return env[override] !== undefined ? override : name;
      };
      // Um leitor compartilhado usa uma única sessão com as credenciais da entrada.
      const suffix = device.role === "saida" ? "SAIDA" : "ENTRADA";
      const username = "USERNAME_" + suffix;
      const password = "PASSWORD_" + suffix;
      const directional = Boolean(env[username] || env[password]);
      if (directional && (!env[username] || !env[password])) {
        throw new Error("Preencha " + username + " e " + password + " para o terminal.");
      }
      const pinEnv = variable("HIKVISION_PUBLIC_KEY_PIN");
      const urlKey = "HIKVISION_BASE_URL_" + device.mac.replace(/:/g, "");
      const url = env[urlKey]?.trim();
      if (url) {
        const address = new URL(url);
        if (address.protocol !== "https:" || address.username || address.password || address.pathname !== "/" || address.search || address.hash) {
          throw new Error("Configure uma origem HTTPS sem credenciais em " + urlKey);
        }
      }
      return { ...device, url, usernameEnv: directional ? username : variable("HIKVISION_USERNAME"),
        passwordEnv: directional ? password : variable("HIKVISION_PASSWORD"),
        pinEnv: env[pinEnv] ? pinEnv : undefined,
        eventTypes: env[variable("HIKVISION_EVENT_TYPES")]?.split(",").map(type => type.trim()) };
    });
  }
  const single = {
    mac: env.HIKVISION_MAC, role: env.HIKVISION_ROLE, url: env.HIKVISION_BASE_URL,
    usernameEnv: "HIKVISION_USERNAME", passwordEnv: "HIKVISION_PASSWORD",
    pinEnv: env.HIKVISION_PUBLIC_KEY_PIN ? "HIKVISION_PUBLIC_KEY_PIN" : undefined,
    eventTypes: env.HIKVISION_EVENT_TYPES?.split(",").map(type => type.trim())
  };
  const devices = terminals<Device>(env.HIKVISION_DEVICES || JSON.stringify([single]));
  for (const device of devices) {
    if (!device.url || !device.usernameEnv || !device.passwordEnv) throw new Error("Configure URL e referências às credenciais de cada terminal.");
    if (device.pinEnv && !env[device.pinEnv]) throw new Error("Chave TLS configurada mas ausente no ambiente.");
  }
  return devices;
}

export function checkIdentity(xml: string, expected: string) {
  const match = xml.match(/<macAddress\b[^>]*>([^<]+)<\/macAddress>/i);
  if (!match || normalizeMac(match[1].trim()) !== expected) throw new Error("MAC do equipamento diverge da configuração.");
}
