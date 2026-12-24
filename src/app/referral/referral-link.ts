/**
 * Referral links. A referrer shares https://www.bridgepay.com.ng/r/<code> (the
 * BridgePay app) or /rb/<code> (BridgePay Business). That page:
 *  - opens the app if it is installed (iOS universal links, Android app links);
 *  - on a phone without it, goes through GET /referral/go/:code, which notes
 *    the click and sends the phone to its store, the code attached on Android
 *    (Play install referrer) and claimed by IP on the iPhone's first launch;
 *  - on a computer, offers the web sign-up with the code filled in.
 * `REFERRAL_LINK_ORIGIN` can point the links at another site.
 */
export type ReferralApp = 'personal' | 'business';

export const DEFAULT_REFERRAL_LINK_ORIGIN = 'https://www.bridgepay.com.ng';
export const WEB_SIGNUP_URL = 'https://app.bridgepay.com.ng/signup';

export const STORES: Record<ReferralApp, { ios: string; androidPackage: string }> = {
  personal: {
    ios: 'https://apps.apple.com/ng/app/bridgepay-app/id6813660028',
    androidPackage: 'com.bridgepayhq.bridgepay',
  },
  business: {
    ios: 'https://apps.apple.com/ng/app/id6818747495',
    androidPackage: 'com.bridgepayhq.bridgepaymerchant',
  },
};

export function referralLink(
  code: string | null | undefined,
  origin: string | null | undefined,
  app: ReferralApp = 'personal',
): string | null {
  if (!code) return null;
  const base = (origin?.trim() || DEFAULT_REFERRAL_LINK_ORIGIN).replace(/\/+$/, '');
  return `${base}/${app === 'business' ? 'rb' : 'r'}/${encodeURIComponent(code)}`;
}

export type InvitePlatform = 'ios' | 'android' | 'other';

export function platformFromUserAgent(ua: string | undefined): InvitePlatform {
  if (!ua) return 'other';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'other';
}

/**
 * Where a link opened on this platform goes: the app's store page (on
 * Android with `ref=<code>` as the install referrer the app reads back), or
 * on a computer the web sign-up with the code filled in.
 */
export function storeUrl(
  app: ReferralApp,
  platform: InvitePlatform,
  code: string | null,
): string {
  const store = STORES[app];
  if (platform === 'ios') return store.ios;
  if (platform === 'android') {
    const page = `https://play.google.com/store/apps/details?id=${store.androidPackage}`;
    return code ? `${page}&referrer=${encodeURIComponent(`ref=${code}`)}` : page;
  }
  return code ? `${WEB_SIGNUP_URL}?ref=${encodeURIComponent(code)}` : WEB_SIGNUP_URL;
}

/** A referral code as people type or share it: letters and digits only. */
export function cleanCode(raw: string | null | undefined): string | null {
  const code = (raw ?? '').trim();
  return /^[A-Za-z0-9]{3,32}$/.test(code) ? code : null;
}
