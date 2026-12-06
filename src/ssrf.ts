import { isIP } from 'node:net';

function ipv4Private(ip: string): boolean {
  const p = ip.split('.').map(Number);
  const [a, b] = p;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

export function isPrivateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return ipv4Private(ip);
  if (v === 6) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return true;
    const mapped = l.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return ipv4Private(mapped[1]);
    const hexMapped = l.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMapped) {
      const hi = parseInt(hexMapped[1], 16);
      const lo = parseInt(hexMapped[2], 16);
      return ipv4Private(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return /^(fc|fd|fe[89ab])/.test(l);
  }
  return false;
}

/** Returns a rejection reason, or null when the URL is a permitted public target. */
export function ssrfViolation(rawUrl: string): string | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return 'Invalid URL';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return `Protocol ${u.protocol} not allowed`;
  if (u.username || u.password) return 'Credentials in URL not allowed';
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return 'Empty host';
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return `Host ${host} is internal`;
  }
  if (isIP(host) && isPrivateIp(host)) return `Address ${host} is private/internal`;
  if (!host.includes('.') && !isIP(host)) return `Host ${host} is not a public hostname`;
  return null;
}

/** Optional DNS-rebinding guard: rejects hostnames resolving to private addresses. */
export async function ssrfViolationDns(rawUrl: string): Promise<string | null> {
  const basic = ssrfViolation(rawUrl);
  if (basic) return basic;
  const host = new URL(rawUrl).hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return null;
  try {
    const { lookup } = await import('node:dns/promises');
    const addrs = await lookup(host, { all: true });
    const bad = addrs.find((a) => isPrivateIp(a.address));
    return bad ? `Host ${host} resolves to private address` : null;
  } catch {
    return null; // unresolved hosts surface as network errors later
  }
}
