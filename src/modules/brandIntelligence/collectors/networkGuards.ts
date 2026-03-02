import dns from 'dns/promises';
import net from 'net';

const PRIVATE_V4_BLOCKS: Array<[number, number]> = [
  [ipToInt('10.0.0.0'), ipToInt('10.255.255.255')],
  [ipToInt('127.0.0.0'), ipToInt('127.255.255.255')],
  [ipToInt('169.254.0.0'), ipToInt('169.254.255.255')],
  [ipToInt('172.16.0.0'), ipToInt('172.31.255.255')],
  [ipToInt('192.168.0.0'), ipToInt('192.168.255.255')],
  [ipToInt('0.0.0.0'), ipToInt('0.255.255.255')],
];

function ipToInt(ip: string): number {
  return ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

function isPrivateV4(ip: string): boolean {
  const asInt = ipToInt(ip);
  return PRIVATE_V4_BLOCKS.some(([start, end]) => asInt >= start && asInt <= end);
}

function isPrivateV6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  return (
    normalized === '::1' ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('fe80') ||
    normalized.startsWith('::ffff:127.') ||
    normalized.startsWith('::ffff:10.') ||
    normalized.startsWith('::ffff:192.168.') ||
    normalized.startsWith('::ffff:172.16.') ||
    normalized.startsWith('::ffff:172.17.') ||
    normalized.startsWith('::ffff:172.18.') ||
    normalized.startsWith('::ffff:172.19.') ||
    normalized.startsWith('::ffff:172.2') ||
    normalized.startsWith('::ffff:172.30.') ||
    normalized.startsWith('::ffff:172.31.')
  );
}

export function assertSafeHttpUrl(input: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('Invalid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http/https URLs are allowed');
  }
  if (!parsed.hostname || parsed.hostname === 'localhost' || parsed.hostname.endsWith('.local')) {
    throw new Error('Host is not allowed');
  }
  return parsed;
}

export async function assertHostIsPublic(hostname: string): Promise<void> {
  const records = await dns.lookup(hostname, { all: true });
  if (!records.length) {
    throw new Error('Host does not resolve');
  }
  for (const record of records) {
    if (net.isIPv4(record.address) && isPrivateV4(record.address)) {
      throw new Error('Private IPv4 targets are blocked');
    }
    if (net.isIPv6(record.address) && isPrivateV6(record.address)) {
      throw new Error('Private IPv6 targets are blocked');
    }
  }
}
