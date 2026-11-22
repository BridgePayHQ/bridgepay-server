import { Request } from 'express';

/**
 * Which proxies may tell us the client's address, for Express's
 * 'trust proxy'. Production runs behind nginx on the same machine, so only
 * loopback is trusted: Express then takes the client address nginx appended
 * to X-Forwarded-For, and ignores anything the client put there itself.
 * Override with TRUST_PROXY (e.g. "loopback, 10.0.0.0/8", or a hop count
 * such as "2") if a load balancer or CDN is added in front.
 *
 * It was `true` (trust every hop), which made the leftmost X-Forwarded-For
 * entry, written by the client, count as their IP: anyone could pick their
 * own address and step around per-IP rate limits.
 */
export function trustProxySetting(value = process.env.TRUST_PROXY): string | number {
  const v = value?.trim();
  if (!v) return 'loopback';
  return /^\d+$/.test(v) ? Number(v) : v;
}

function normalise(ip: string): string {
  if (ip === '::1') return '127.0.0.1';
  if (ip.startsWith('::ffff:')) return ip.substring(7);
  return ip;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * The client's IP address, as Express resolved it under 'trust proxy'
 * (see trustProxySetting). Raw forwarding headers are not read, because a
 * client can send any value in them; Cloudflare's cf-connecting-ip is only
 * used when TRUST_CLOUDFLARE=true says the API really sits behind it.
 *
 * X-Real-IP is used only when the request reached us from nginx on this
 * machine with no X-Forwarded-For, i.e. nginx set X-Real-IP itself.
 */
export const getUserIpAddress = (req: Request): string => {
  if (process.env.TRUST_CLOUDFLARE === 'true') {
    const cf = req.headers['cf-connecting-ip'];
    if (typeof cf === 'string' && cf) return normalise(cf.trim());
  }

  const ip = req.ip || req.socket?.remoteAddress || '';
  if (LOOPBACK.has(ip) && !req.headers['x-forwarded-for']) {
    const realIp = req.headers['x-real-ip'];
    if (typeof realIp === 'string' && realIp) return normalise(realIp.trim());
  }
  return normalise(ip);
};
