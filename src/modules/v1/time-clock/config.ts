export type TerminalRole = "entrada" | "saida" | "ambos";
export type Terminal = { mac: string; role: TerminalRole };

export function normalizeMac(mac: string) {
  const compact = String(mac).replace(/[:-]/g, "").toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(compact)) throw new Error("MAC de terminal inválido.");
  return compact.match(/../g).join(":");
}

export function terminals<T extends Terminal>(json: string): T[] {
  const list = JSON.parse(json || "[]");
  if (!Array.isArray(list) || !list.length) throw new Error("Configure a lista de terminais.");
  const seen = new Set<string>();
  return list.map(item => {
    const mac = normalizeMac(item.mac);
    if (seen.has(mac) || !["entrada", "saida", "ambos"].includes(item.role)) {
      throw new Error("MAC duplicado ou papel de terminal inválido.");
    }
    seen.add(mac);
    return { ...item, mac };
  });
}

export function directionDevices(env: NodeJS.ProcessEnv): Terminal[] {
  const roles = new Map<string, TerminalRole>();
  for (const [value, role] of [[env.DEVICE_ENTRADA, "entrada"], [env.DEVICE_SAIDA, "saida"]] as const) {
    if (!value?.trim()) continue;
    for (const item of value.split(",")) {
      const mac = normalizeMac(item.trim());
      const previous = roles.get(mac);
      roles.set(mac, previous && previous !== role ? "ambos" : role);
    }
  }
  return Array.from(roles, ([mac, role]) => ({ mac, role }));
}
