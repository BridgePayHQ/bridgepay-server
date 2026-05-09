import { Request } from 'express';

/**
 * Extracts the user's real IP address from the request.
 * Handles Cloudflare (cf-connecting-ip) and standard proxies (x-forwarded-for).
 */
export const getUserIpAddress = (req: Request): string => {
  return (
    (req.headers['cf-connecting-ip'] as string) ||
    (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
    req.ip ||
    req.socket?.remoteAddress ||
    ''
  );
};
