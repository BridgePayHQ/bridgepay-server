import { KYCService } from './kyc.service';
import { KYCDocumentType } from '../schemas/kyc-document.schema';
import { TierLevel } from '../schemas/tier.schema';

/**
 * The personal tier ladder: a tier is reached only once an admin has
 * approved every document it needs (and every tier below it).
 */
function setup(approved: KYCDocumentType[], startTier = TierLevel.TIER_1) {
  const docs = approved.map((type) => ({
    type,
    // An identity document with its face photo: two files.
    files: [{}, {}],
  }));
  const user = {
    tier: startTier,
    account_type: 'INDIVIDUAL',
    identity_number: '22222222222',
    phone: { phone_number: '08012345678' },
    dob: '1990-01-01',
    address_id: 'addr1',
  };
  const userModel = {
    findById: jest.fn().mockResolvedValue(user),
    findOneAndUpdate: jest.fn().mockResolvedValue(user),
  };
  const service = new KYCService(
    { find: jest.fn().mockResolvedValue(docs) } as never,
    userModel as never,
    {
      findById: jest.fn().mockResolvedValue({
        street: '1 Road',
        city: 'Ikeja',
        state: 'Lagos',
        lga: 'Ikeja',
        country: 'Nigeria',
      }),
    } as never,
    { enqueueNotification: jest.fn().mockResolvedValue(undefined) } as never,
    {} as never,
  );
  const tierSetTo = (): TierLevel => {
    const calls = userModel.findOneAndUpdate.mock.calls as [
      unknown,
      { tier: TierLevel },
    ][];
    return calls.at(-1)?.[1].tier ?? startTier;
  };
  return { service, tierSetTo };
}

const TIER_2_DOCS = [
  KYCDocumentType.NIN,
  KYCDocumentType.UTILITY_BILL,
  KYCDocumentType.SOCIAL_MEDIA_PROFILE,
];

describe('Personal tier ladder', () => {
  it('reaches Tier 2 once every Tier 2 document is approved', async () => {
    const { service, tierSetTo } = setup(TIER_2_DOCS);
    await service.evaluateUserTier('user1');
    expect(tierSetTo()).toBe(TierLevel.TIER_2);
  });

  it('stays below Tier 2 while one Tier 2 document is still unapproved', async () => {
    const { service, tierSetTo } = setup([
      KYCDocumentType.NIN,
      KYCDocumentType.UTILITY_BILL,
    ]);
    await service.evaluateUserTier('user1');
    expect(tierSetTo()).toBe(TierLevel.TIER_1);
  });

  it('reaches Tier 3 once Enhanced Due Diligence and Proof of Funds are approved too', async () => {
    const { service, tierSetTo } = setup(
      [
        ...TIER_2_DOCS,
        KYCDocumentType.ENHANCED_DUE_DILIGENCE,
        KYCDocumentType.PROOF_OF_FUNDS,
      ],
      TierLevel.TIER_2,
    );
    await service.evaluateUserTier('user1');
    expect(tierSetTo()).toBe(TierLevel.TIER_3);
  });

  it('needs both Tier 3 documents', async () => {
    const { service, tierSetTo } = setup(
      [...TIER_2_DOCS, KYCDocumentType.PROOF_OF_FUNDS],
      TierLevel.TIER_2,
    );
    await service.evaluateUserTier('user1');
    expect(tierSetTo()).toBe(TierLevel.TIER_2);
  });

  it('never skips Tier 2: Tier 3 documents alone do not lift a Tier 1 account', async () => {
    const { service, tierSetTo } = setup([
      KYCDocumentType.ENHANCED_DUE_DILIGENCE,
      KYCDocumentType.PROOF_OF_FUNDS,
    ]);
    await service.evaluateUserTier('user1');
    expect(tierSetTo()).toBe(TierLevel.TIER_1);
  });
});
