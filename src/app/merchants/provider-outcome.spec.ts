import { BadRequestException } from '@nestjs/common';
import { ProviderException } from '@common/exceptions/provider.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import {
  UnconfirmedTransferError,
  classifyProviderFailure,
  safeHavenChargesKobo,
  statusFromQuery,
} from './provider-outcome';

/** What the SafeHaven client throws for an HTTP error it does not special-case. */
const apiError = (originalError: string) =>
  new ProviderException(
    'SafeHaven API error',
    ErrorCodes.PROVIDER_ERROR,
    'safehaven',
    '/transfers',
    { originalError },
  );

describe('classifyProviderFailure', () => {
  it('treats an explicit refusal as rejected: nothing was paid', () => {
    expect(
      classifyProviderFailure(new BadRequestException('Invalid Account')),
    ).toBe('rejected');
    expect(
      classifyProviderFailure(
        new ProviderException(
          'SafeHaven authentication failed',
          ErrorCodes.UNAUTHORIZED,
          'safehaven',
          '/transfers',
        ),
      ),
    ).toBe('rejected');
    expect(
      classifyProviderFailure(apiError('Request failed with status code 422')),
    ).toBe('rejected');
    expect(
      classifyProviderFailure(apiError('Request failed with status code 404')),
    ).toBe('rejected');
  });

  it('treats a connection that was never made as not sent', () => {
    expect(
      classifyProviderFailure(apiError('connect ECONNREFUSED 10.0.0.1:443')),
    ).toBe('not_sent');
    expect(
      classifyProviderFailure(
        apiError('getaddrinfo ENOTFOUND api.safehavenmfb.com'),
      ),
    ).toBe('not_sent');
    expect(
      classifyProviderFailure(new Error('getaddrinfo EAI_AGAIN host')),
    ).toBe('not_sent');
  });

  it('treats everything that may have reached the bank without an answer as unknown', () => {
    // A timeout, as the client reports it.
    expect(
      classifyProviderFailure(
        new ProviderException(
          'The payment network is currently unresponsive (Local Timeout).',
          ErrorCodes.PROVIDER_ERROR,
          'safehaven',
          '/transfers',
          { originalError: 'timeout of 60000ms exceeded' },
        ),
      ),
    ).toBe('unknown');
    expect(
      classifyProviderFailure(apiError('Request failed with status code 502')),
    ).toBe('unknown');
    expect(
      classifyProviderFailure(apiError('Request failed with status code 500')),
    ).toBe('unknown');
    // 408 is a timeout wearing a 4xx.
    expect(
      classifyProviderFailure(apiError('Request failed with status code 408')),
    ).toBe('unknown');
    expect(classifyProviderFailure(new Error('ECONNRESET'))).toBe('unknown');
    expect(classifyProviderFailure(new Error('socket hang up'))).toBe(
      'unknown',
    );
  });

  it('treats "Duplicate transaction" as unknown: an earlier attempt with this reference got through', () => {
    expect(
      classifyProviderFailure(new BadRequestException('Duplicate transaction')),
    ).toBe('unknown');
    expect(
      classifyProviderFailure(new BadRequestException('duplicate reference')),
    ).toBe('unknown');
  });

  it('errs on the side of unknown for anything it does not recognise', () => {
    expect(classifyProviderFailure(undefined)).toBe('unknown');
    expect(classifyProviderFailure('boom')).toBe('unknown');
    expect(classifyProviderFailure(new Error('something new'))).toBe('unknown');
    expect(
      classifyProviderFailure(
        new ProviderException('SafeHaven API error', ErrorCodes.PROVIDER_ERROR),
      ),
    ).toBe('unknown');
  });
});

describe('UnconfirmedTransferError', () => {
  it('keeps the cause and its message', () => {
    const cause = new Error('socket hang up');
    const err = new UnconfirmedTransferError(cause);
    expect(err.cause).toBe(cause);
    expect(err.message).toBe('socket hang up');
    expect(err).toBeInstanceOf(Error);
  });
});

describe('statusFromQuery', () => {
  it('takes a status word when SafeHaven gives one', () => {
    expect(statusFromQuery({ status: 'Reversed' })).toBe('Reversed');
  });

  it('treats NIP 00 as completed and every other code as still open', () => {
    // The sandbox's answer for a completed transfer, 30 Sep 2026.
    expect(statusFromQuery({ responseCode: '00' })).toBe('completed');
    expect(statusFromQuery({ responseCode: '09' })).toBe('pending');
    expect(statusFromQuery({ responseCode: '25' })).toBe('pending');
    expect(statusFromQuery({})).toBe('pending');
    expect(statusFromQuery(null)).toBe('pending');
  });
});

describe('safeHavenChargesKobo', () => {
  it('reads SafeHaven’s fee, VAT and stamp duty from its answer, in kobo', () => {
    expect(
      safeHavenChargesKobo({
        status: 'Completed',
        fees: 10,
        vat: 0.75,
        stampDuty: '50',
      }),
    ).toEqual({ fee_kobo: 1_000, vat_kobo: 75, stamp_duty_kobo: 5_000 });
  });

  it('is null when the answer carries none of them', () => {
    expect(safeHavenChargesKobo({ status: 'Completed' })).toBeNull();
    expect(safeHavenChargesKobo(null)).toBeNull();
    expect(safeHavenChargesKobo('Completed')).toBeNull();
  });
});
