/**
 * FundPaymentRequestDto: the PIN is required to pay from the wallet (as for a
 * transfer) and not needed for a bank transfer. The apps send `pin`; before
 * this field existed the global ValidationPipe (forbidNonWhitelisted) rejected
 * every wallet payment from the mobile app, whatever the PIN.
 */
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { FundPaymentRequestDto } from './payment-requests.dto';

async function errorsFor(body: Record<string, unknown>) {
  const dto = plainToInstance(FundPaymentRequestDto, body);
  const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
  return errors.map((e) => e.property);
}

describe('FundPaymentRequestDto', () => {
  it('accepts a wallet payment with a PIN (the mobile app body)', async () => {
    expect(await errorsFor({ funding_method: 'WALLET', pin: '1234' })).toEqual([]);
  });

  it('accepts a 6-digit PIN, like a transfer', async () => {
    expect(await errorsFor({ funding_method: 'WALLET', pin: '123456' })).toEqual([]);
  });

  it('requires the PIN for a wallet payment', async () => {
    expect(await errorsFor({ funding_method: 'WALLET' })).toEqual(['pin']);
  });

  it('rejects a PIN that is not 4 to 6 digits', async () => {
    expect(await errorsFor({ funding_method: 'WALLET', pin: '12a4' })).toEqual(['pin']);
    expect(await errorsFor({ funding_method: 'WALLET', pin: '123' })).toEqual(['pin']);
  });

  it('does not need a PIN for a bank transfer', async () => {
    expect(await errorsFor({ funding_method: 'BANK_TRANSFER' })).toEqual([]);
  });
});
