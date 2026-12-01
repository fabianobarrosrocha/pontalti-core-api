import { execFile } from "child_process";
import { release } from "os";
import { promisify } from "util";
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

function discoverLocal(mac: string): Promise<URL> {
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

// A resposta pode chegar ao Wi-Fi do Windows sem ser encaminhada ao socket do WSL.
async function discoverOnWindows(mac: string): Promise<URL> {
  const expected = normalizeMac(mac);
  const script = `
$ErrorActionPreference = 'Stop'
$expected = '${expected.replace(/:/g, "-")}'
$udp = [Net.Sockets.UdpClient]::new()
try {
  $udp.ExclusiveAddressUse = $false
  $udp.Client.SetSocketOption([Net.Sockets.SocketOptionLevel]::Socket, [Net.Sockets.SocketOptionName]::ReuseAddress, $true)
  $udp.Client.Bind([Net.IPEndPoint]::new([Net.IPAddress]::Any, 37020))
  $group = [Net.IPAddress]::Parse('239.255.255.250')
  $udp.JoinMulticastGroup($group)
  $probe = [Text.Encoding]::UTF8.GetBytes('<Probe><Uuid>' + [guid]::NewGuid() + '</Uuid><Types>inquiry</Types></Probe>')
  [void]$udp.Send($probe, $probe.Length, [Net.IPEndPoint]::new($group,37020))
  $clock = [Diagnostics.Stopwatch]::StartNew()
  while ($clock.ElapsedMilliseconds -lt 3500) {
    if (!$udp.Client.Poll(200000, [Net.Sockets.SelectMode]::SelectRead)) { continue }
    $sender = [Net.IPEndPoint]::new([Net.IPAddress]::Any,0)
    $data = $udp.Receive([ref]$sender)
    $xml = [Text.Encoding]::UTF8.GetString($data)
    if ($xml -match '<MAC>([^<]+)</MAC>' -and ($Matches[1] -replace ':','-') -eq $expected) {
      Write-Output ($sender.Address.ToString() + ' ' + [Convert]::ToBase64String($data))
      return
    }
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
} finally {
  $udp.Dispose()
}
# Uma conexão HTTPS anterior pode ter identificado o aparelho na tabela de vizinhos.
$ips = @(Get-NetNeighbor -AddressFamily IPv4 | Where-Object {
  $_.LinkLayerAddress -eq $expected -and $_.State -in 'Reachable','Stale','Delay','Probe','Permanent'
} | Select-Object -ExpandProperty IPAddress -Unique)
if ($ips.Count -eq 1) { Write-Output ('neighbor ' + $ips[0]) }
`;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const { stdout } = await promisify(execFile)("powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { timeout: 15000, maxBuffer: 256 * 1024 });
  const [source, value] = stdout.trim().split(/\s+/);
  const url = source === "neighbor" && isIPv4(value) ? new URL("https://" + value) :
    value && discoveredUrl(Buffer.from(value, "base64").toString("utf8"), source, expected);
  if (!url) throw new Error("Terminal " + expected + " não localizado pelo Windows.");
  console.log(expected, "localizado pelo Windows em", url.origin);
  return url;
}

export async function discover(mac: string): Promise<URL> {
  try {
    return await discoverLocal(mac);
  } catch (error) {
    if (process.platform !== "linux" || !/microsoft/i.test(release())) throw error;
    return discoverOnWindows(mac);
  }
}
