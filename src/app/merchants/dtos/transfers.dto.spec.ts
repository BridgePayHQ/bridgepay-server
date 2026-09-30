import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { QuoteTransferDto } from './transfers.dto';

const body = (overrides: Record<string, unknown> = {}) => ({
  purpose_id: '6aba4550ba107adbd549ba56',
  amount_kobo: 50_000,
  bank_code: '000013',
  account_number: '0123456789',
  ...overrides,
});

async function check(overrides: Record<string, unknown> = {}) {
  const dto = plainToInstance(QuoteTransferDto, body(overrides));
  const errors = await validate(dto);
  return { dto, fields: errors.map((e) => e.property) };
}

describe('QuoteTransferDto', () => {
  it('accepts a transfer with or without a note', async () => {
    expect((await check()).fields).toEqual([]);
    expect((await check({ narration: 'Invoice 204' })).fields).toEqual([]);
  });

  it('needs a ten-digit account number and a plausible bank code', async () => {
    expect((await check({ account_number: '12345' })).fields).toEqual([
      'account_number',
    ]);
    expect((await check({ account_number: '01234567ab' })).fields).toEqual([
      'account_number',
    ]);
    expect((await check({ bank_code: '' })).fields).toEqual(['bank_code']);
    expect((await check({ bank_code: '00 13' })).fields).toEqual(['bank_code']);
  });

  it('needs a whole, positive amount in kobo', async () => {
    expect((await check({ amount_kobo: 0 })).fields).toEqual(['amount_kobo']);
    expect((await check({ amount_kobo: 10.5 })).fields).toEqual([
      'amount_kobo',
    ]);
    expect((await check({ amount_kobo: '50000' })).fields).toEqual([
      'amount_kobo',
    ]);
  });

  it('strips line breaks and control characters from the note and caps its length', async () => {
    const { dto, fields } = await check({
      narration: '  Invoice\n204\u0000  for\tMay ',
    });
    expect(fields).toEqual([]);
    expect(dto.narration).toBe('Invoice 204 for May');

    expect((await check({ narration: 'x'.repeat(61) })).fields).toEqual([
      'narration',
    ]);
  });
});
