import express from 'express';
import type { Request } from 'express';
import { getUserIpAddress, trustProxySetting } from './request.util';

/** A request as Express sees it behind the given trust setting. */
function requestFrom(
  socketAddress: string,
  headers: Record<string, string>,
  trust: string | number = 'loopback',
): Request {
  const app = express();
  app.set('trust proxy', trust);
  const req = Object.create(app.request) as Request & { app: express.Application };
  Object.assign(req, {
    app,
    headers,
    socket: { remoteAddress: socketAddress },
    connection: { remoteAddress: socketAddress },
  });
  return req;
}

describe('trustProxySetting', () => {
  it('trusts only this machine by default', () => {
    expect(trustProxySetting(undefined)).toBe('loopback');
    expect(trustProxySetting('')).toBe('loopback');
  });
  it('takes a hop count or a list from TRUST_PROXY', () => {
    expect(trustProxySetting('2')).toBe(2);
    expect(trustProxySetting('loopback, 10.0.0.0/8')).toBe('loopback, 10.0.0.0/8');
  });
});

describe('getUserIpAddress behind nginx on this machine', () => {
  const OLD = process.env.TRUST_CLOUDFLARE;
  afterEach(() => {
    process.env.TRUST_CLOUDFLARE = OLD;
  });

  it('uses the address nginx appended, not one the client wrote', () => {
    // The client sent "X-Forwarded-For: 1.2.3.4"; nginx appended the real 41.58.0.9.
    const req = requestFrom('127.0.0.1', { 'x-forwarded-for': '1.2.3.4, 41.58.0.9' });
    expect(getUserIpAddress(req)).toBe('41.58.0.9');
  });

  it('ignores a cf-connecting-ip header the client made up', () => {
    const req = requestFrom('127.0.0.1', {
      'cf-connecting-ip': '1.2.3.4',
      'x-forwarded-for': '41.58.0.9',
    });
    expect(getUserIpAddress(req)).toBe('41.58.0.9');
  });

  it('uses cf-connecting-ip only when told the API is behind Cloudflare', () => {
    process.env.TRUST_CLOUDFLARE = 'true';
    const req = requestFrom('127.0.0.1', { 'cf-connecting-ip': '41.58.0.9' });
    expect(getUserIpAddress(req)).toBe('41.58.0.9');
  });

  it('ignores forwarding headers from a client connecting directly', () => {
    const req = requestFrom('41.58.0.9', { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '1.2.3.4' });
    expect(getUserIpAddress(req)).toBe('41.58.0.9');
  });

  it("falls back to nginx's X-Real-IP when it sends no X-Forwarded-For", () => {
    const req = requestFrom('127.0.0.1', { 'x-real-ip': '41.58.0.9' });
    expect(getUserIpAddress(req)).toBe('41.58.0.9');
  });
});
