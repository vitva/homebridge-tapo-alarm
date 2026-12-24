import dgram from 'node:dgram';
import os from 'node:os';

const TAPO_PORT = 20002;
const PROBE = Buffer.from('020000010000000000000000463cb5d3', 'hex');

export interface TapoDiscoveryDevice {
  id: string;
  ip: string;
  mac: string;
  type: string;
  model: string;
  protocol: string;
  port: number;
  nickname: string;
}

interface DiscoveryOptions {
  timeoutMs?: number;
  hosts?: string[];
  sweep?: boolean;
}

function getIPv4Interfaces(): Array<{ address: string; broadcast: string }> {
  const result: Array<{ address: string; broadcast: string }> = [];

  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) {
        continue;
      }

      const address = entry.address.split('.').map(Number);
      const mask = entry.netmask.split('.').map(Number);
      const broadcast = address
        .map((octet, index) => (octet & mask[index]) | (~mask[index] & 255))
        .join('.');

      result.push({ address: entry.address, broadcast });
    }
  }

  return result;
}

export function parseTapoDiscoveryMessage(
  message: Buffer,
  sourceIp: string
): TapoDiscoveryDevice | null {
  let payload: any;

  try {
    payload = JSON.parse(message.subarray(16).toString());
  } catch {
    return null;
  }

  const result = payload?.result ?? payload;
  if (!result || typeof result.device_id !== 'string' || !result.device_id) {
    return null;
  }

  const encryption = result.mgt_encrypt_schm ?? {};

  return {
    id: result.device_id,
    ip: result.ip || sourceIp,
    mac: String(result.mac ?? '').toUpperCase(),
    type: String(result.device_type ?? ''),
    model: String(result.device_model ?? '').replace(/\(.*\)$/, '').trim(),
    protocol:
      encryption.encrypt_type === 'KLAP'
        ? 'klap'
        : String(encryption.encrypt_type ?? 'unknown').toLowerCase(),
    port: Number(encryption.http_port) || 80,
    nickname: String(result.nickname ?? '')
  };
}

export function isTapoH100(device: TapoDiscoveryDevice): boolean {
  const model = String(device.model ?? '').trim().toUpperCase();
  const type = String(device.type ?? '').trim().toUpperCase();

  // Model is the strongest identifier. Firmware variants may expose the hub
  // as SMART.TAPOHUB, SMART.HUB, or another type containing the HUB token.
  return /^H100(?:$|[^0-9])/.test(model) || type.includes('HUB');
}

export function discoverTapoDevices({
  timeoutMs = 3000,
  hosts = [],
  sweep = false
}: DiscoveryOptions = {}): Promise<TapoDiscoveryDevice[]> {
  return new Promise((resolve) => {
    const found = new Map<string, TapoDiscoveryDevice>();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let closed = false;
    let resolved = false;

    const finish = () => {
      if (resolved) {
        return;
      }
      resolved = true;
      closed = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // The socket may already be closed after a bind error.
      }
      resolve([...found.values()]);
    };

    const timer = setTimeout(finish, timeoutMs);

    socket.on('message', (message, info) => {
      if (info.port !== TAPO_PORT) {
        return;
      }
      const device = parseTapoDiscoveryMessage(message, info.address);
      if (device) {
        found.set(device.id, device);
      }
    });

    socket.on('error', () => {
      // A failed interface/broadcast must not prevent discovery on others.
    });

    socket.bind(0, async () => {
      try {
        socket.setBroadcast(true);
      } catch {
        // Continue with the available broadcast targets.
      }

      const networkInterfaces = getIPv4Interfaces();
      const targets = new Set([
        '255.255.255.255',
        ...networkInterfaces.map((item) => item.broadcast),
        ...hosts.filter((host) => typeof host === 'string' && host.length > 0)
      ]);

      const send = (host: string) =>
        new Promise<void>((sendResolve) => {
          if (closed) {
            sendResolve();
            return;
          }
          try {
            socket.send(PROBE, TAPO_PORT, host, () => sendResolve());
          } catch {
            sendResolve();
          }
        });

      for (let round = 0; round < 3 && !closed; round++) {
        for (const host of targets) {
          await send(host);
        }

        if (round === 0 && sweep && !closed) {
          for (const networkInterface of networkInterfaces) {
            const base = networkInterface.address.split('.').slice(0, 3).join('.');
            for (let octet = 1; octet < 255 && !closed; octet++) {
              await send(`${base}.${octet}`);
            }
          }
        }

        if (!closed) {
          await new Promise((delayResolve) =>
            setTimeout(delayResolve, Math.min(500, timeoutMs / 4))
          );
        }
      }
    });
  });
}
