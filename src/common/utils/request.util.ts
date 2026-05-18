import { Request } from 'express';

/**
 * Extracts the user's real IP address from the request.
 * Handles Cloudflare (cf-connecting-ip) and standard proxies (x-forwarded-for).
 */
export const getUserIpAddress = (req: Request): string => {
  const ip =
    (req.headers['cf-connecting-ip'] as string) ||
    (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
    (req.headers['x-real-ip'] as string) ||
    req.ip ||
    req.socket?.remoteAddress ||
    '';

  // Normalize loopback / IPv6 mapped IPv4
  if (ip === '::1') {
    return '127.0.0.1';
  }
  if (ip.startsWith('::ffff:')) {
    return ip.substring(7);
  }
  return ip;
};
