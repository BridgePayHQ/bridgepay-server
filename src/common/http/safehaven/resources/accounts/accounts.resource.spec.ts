import type { AxiosInstance } from 'axios';
import { AccountsResource, SafeHavenRefusedError } from './accounts.resource';

describe('AccountsResource.createCorporateSubAccount', () => {
  const input = {
    phoneNumber: '+2348012345678',
    emailAddress: 'office@gracechapel.org',
    externalReference: 'REF-1',
    identityId: 'sh-identity-1',
    companyRegistrationNumber: 'RC123456',
    identityType: 'vID' as const,
    autoSweep: false,
  };
  const resourceAnswering = (body: unknown) =>
    new AccountsResource({
      post: jest.fn().mockResolvedValue({ status: 200, data: body }),
    } as unknown as AxiosInstance);

  it('returns the account when SafeHaven sends a number', async () => {
    const account = await resourceAnswering({
      statusCode: 200,
      message: 'Account created',
      data: { _id: 'sh-1', accountNumber: '0123456789', accountName: 'Grace' },
    }).createCorporateSubAccount(input);
    expect(account).toMatchObject({ _id: 'sh-1', accountNumber: '0123456789' });
  });

  it('treats an HTTP-200 answer with no account as a refusal, keeping the reply', async () => {
    // What SafeHaven really sends when the director doesn't match CAC.
    const body = { statusCode: 200, message: 'No director match provided details' };
    const refused = resourceAnswering(body).createCorporateSubAccount(input);
    await expect(refused).rejects.toBeInstanceOf(SafeHavenRefusedError);
    await expect(refused).rejects.toMatchObject({
      providerMessage: 'No director match provided details',
      reply: body,
    });
  });

  it('treats data: null as a refusal too', async () => {
    const body = { statusCode: 200, message: 'Unable to create sub account.', data: null };
    await expect(
      resourceAnswering(body).createCorporateSubAccount(input),
    ).rejects.toThrow('Unable to create sub account.');
  });

  it('keeps the id and the reply when the account has no number yet', async () => {
    const body = {
      statusCode: 200,
      message: 'Pending',
      data: { _id: 'sh-2', status: 'PENDING' },
    };
    const account = await resourceAnswering(body).createCorporateSubAccount(input);
    expect(account).toMatchObject({ _id: 'sh-2', safehavenReply: body });
  });
});
