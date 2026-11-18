import { BadRequestException } from '@nestjs/common';
import {
  institutionCodeFor,
  isValidNuban,
  rankBankCandidates,
} from '../bank-suggestions.util';
import { BankSuggestionsService } from './bank-suggestions.service';

const bank = (name: string, bankCode: string, nubanCode?: string | null) => ({
  _id: bankCode,
  name,
  bankCode,
  code: bankCode,
  nubanCode,
});

const BANKS = [
  bank('First Bank of Nigeria', '000016'),
  bank('GTBANK PLC', '000013'),
  bank('FCMB', '000003'),
  bank('OPAY', '100004'),
  bank('PALMPAY', '100033'),
  bank('MONIEPOINT MICROFINANCE BANK', '090405'),
  bank('Example MFB', '090999', '50547'),
];

describe('NUBAN checks', () => {
  it('matches the CBN worked example for a deposit money bank', () => {
    expect(isValidNuban('0000014579', '011')).toBe(true);
    expect(isValidNuban('0000014578', '011')).toBe(false);
  });

  it('prefixes 5-digit institution codes with 9', () => {
    expect(isValidNuban('0000000011', '50547')).toBe(true);
    expect(isValidNuban('0000000012', '50547')).toBe(false);
  });

  it('rejects malformed input', () => {
    expect(isValidNuban('123', '011')).toBe(false);
    expect(isValidNuban('0000014579', '0111')).toBe(false);
  });

  it('prefers the provider code, then the NIP mapping', () => {
    expect(institutionCodeFor(bank('Any', '000016', '50547'))).toBe('50547');
    expect(institutionCodeFor(bank('FCMB', '000003'))).toBe('214');
    expect(institutionCodeFor(bank('Unknown', '000099'))).toBeNull();
  });
});

describe('rankBankCandidates', () => {
  const codes = (list: { bankCode: string }[]) => list.map((b) => b.bankCode);

  it('finds check-digit matches', () => {
    expect(codes(rankBankCandidates('0000014579', BANKS))).toContain('000016');
    expect(codes(rankBankCandidates('0000000011', BANKS))).toContain('090999');
  });

  it('puts used banks first, then phone-number wallets', () => {
    expect(
      codes(rankBankCandidates('8031234567', BANKS, ['000013'])).slice(0, 4),
    ).toEqual(['000013', '100004', '100033', '090405']);
  });
});

describe('BankSuggestionsService', () => {
  const account = '8031234567';
  let nameEnquiry: jest.Mock;
  let cache: { get: jest.Mock; set: jest.Mock; wrap: jest.Mock };
  let redis: { incr: jest.Mock; expire: jest.Mock };
  let service: BankSuggestionsService;

  beforeEach(() => {
    nameEnquiry = jest.fn(({ bankCode }: { bankCode: string }) =>
      bankCode === '100004'
        ? Promise.resolve({ accountName: 'ADA OBI', sessionId: 'secret' })
        : Promise.reject(new BadRequestException('Invalid account')),
    );
    cache = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue('OK'),
      wrap: jest.fn().mockResolvedValue(BANKS),
    };
    redis = {
      incr: jest.fn().mockResolvedValue(1),
      expire: jest.fn().mockResolvedValue(1),
    };
    const query = {
      sort: () => query,
      limit: () => query,
      select: () => query,
      lean: () => Promise.resolve([]),
    };
    service = new BankSuggestionsService(
      { find: () => query } as never,
      { transfers: () => ({ nameEnquiry }) } as never,
      cache as never,
      redis as never,
    );
  });

  it('returns only confirmed banks, without the account name', async () => {
    const result = await service.suggest('user-1', account);

    expect(result).toEqual({
      banks: [{ name: 'OPAY', bank_code: '100004' }],
      verified: true,
    });
    expect(JSON.stringify(result)).not.toContain('ADA');
    expect(cache.set).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(cache.set.mock.calls)).not.toContain(account);
    expect(nameEnquiry).toHaveBeenCalledWith(expect.anything(), {
      timeoutMs: 6000,
      probe: true,
    });
  });

  it('never checks more than eight banks', async () => {
    cache.wrap.mockResolvedValue(
      Array.from({ length: 30 }, (_, i) =>
        bank(`Wallet ${i}`, i % 2 ? '100004' : '100033'),
      ).concat(
        Array.from({ length: 20 }, (_, i) =>
          bank(`Bank ${i}`, `70${String(i).padStart(4, '0')}`, '011'),
        ),
      ),
    );
    await service.suggest('user-1', '0000014579');
    expect(nameEnquiry.mock.calls.length).toBeLessThanOrEqual(8);
  });

  it('does not report or cache "no bank" when the provider fails', async () => {
    nameEnquiry.mockRejectedValue(new Error('provider down'));

    await expect(service.suggest('user-1', account)).resolves.toEqual({
      banks: [],
      verified: false,
    });
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('stops checking banks after the hourly limit', async () => {
    redis.incr.mockResolvedValue(21);

    await expect(service.suggest('user-1', account)).resolves.toEqual({
      banks: [],
      verified: false,
    });
    expect(nameEnquiry).not.toHaveBeenCalled();
  });

  it('serves repeat lookups from the cache', async () => {
    const cached = { banks: [], verified: true };
    cache.get.mockResolvedValue(JSON.stringify(cached));

    await expect(service.suggest('user-1', account)).resolves.toEqual(cached);
    expect(redis.incr).not.toHaveBeenCalled();
    expect(nameEnquiry).not.toHaveBeenCalled();
  });
});
