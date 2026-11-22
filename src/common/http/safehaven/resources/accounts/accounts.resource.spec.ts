import type { AxiosInstance } from 'axios';
import { AccountsResource } from './accounts.resource';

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

  it("keeps SafeHaven's whole reply when it sends no account at all", async () => {
    const body = { statusCode: 200, message: 'Request received', data: null };
    const account = await resourceAnswering(body).createCorporateSubAccount(input);
    expect(account.accountNumber).toBeUndefined();
    expect(account).toMatchObject({
      providerMessage: 'Request received',
      safehavenReply: body,
    });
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
