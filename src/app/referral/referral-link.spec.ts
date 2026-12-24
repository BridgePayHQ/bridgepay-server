import {
  cleanCode,
  platformFromUserAgent,
  referralLink,
  storeUrl,
} from './referral-link';

describe('referral links', () => {
  it('is /r/<code> for the BridgePay app and /rb/<code> for Business', () => {
    expect(referralLink('bpfo29', undefined)).toBe('https://www.bridgepay.com.ng/r/bpfo29');
    expect(referralLink('bpfo29', undefined, 'business')).toBe(
      'https://www.bridgepay.com.ng/rb/bpfo29',
    );
    expect(referralLink('bpfo29', 'https://example.com/')).toBe('https://example.com/r/bpfo29');
    expect(referralLink(null, undefined)).toBeNull();
  });

  it('tells phones apart by user agent', () => {
    expect(
      platformFromUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15',
      ),
    ).toBe('ios');
    expect(platformFromUserAgent('Mozilla/5.0 (Linux; Android 14; SM-A145F)')).toBe('android');
    expect(platformFromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('other');
  });

  it('sends Android to the Play Store with the code as the install referrer', () => {
    expect(storeUrl('personal', 'android', 'bpfo29')).toBe(
      'https://play.google.com/store/apps/details?id=com.bridgepayhq.bridgepay&referrer=ref%3Dbpfo29',
    );
    expect(storeUrl('business', 'android', 'bpfo29')).toContain(
      'id=com.bridgepayhq.bridgepaymerchant&referrer=ref%3Dbpfo29',
    );
  });

  it('sends iPhones to the App Store and computers to the web sign-up', () => {
    expect(storeUrl('personal', 'ios', 'bpfo29')).toContain('id6813660028');
    expect(storeUrl('business', 'ios', 'bpfo29')).toContain('id6818747495');
    expect(storeUrl('personal', 'other', 'bpfo29')).toBe(
      'https://app.bridgepay.com.ng/signup?ref=bpfo29',
    );
  });

  it('accepts only plain codes', () => {
    expect(cleanCode(' bpfo29 ')).toBe('bpfo29');
    expect(cleanCode('bp fo')).toBeNull();
    expect(cleanCode('<script>')).toBeNull();
  });
});
