import { KYCService } from './kyc.service';
import { KYCDocumentType } from '../schemas/kyc-document.schema';
import { TierLevel } from '../schemas/tier.schema';

/**
 * The personal tier ladder: a tier is reached only once an admin has
 * approved every document it needs (and every tier below it).
 */
function setup(
  approved: KYCDocumentType[],
  startTier = TierLevel.TIER_1,
  idFiles = 1,
) {
  const docs = approved.map((type) => ({
    type,
    // An ID document sent before the selfie was its own upload carried the
    // face photo as a second file.
    files: Array.from({ length: type === KYCDocumentType.NIN ? idFiles : 1 }, () => ({})),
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

const TIER_2_DOCS = [KYCDocumentType.NIN, KYCDocumentType.UTILITY_BILL];
const TIER_3_DOCS = [KYCDocumentType.SELFIE, KYCDocumentType.SOCIAL_MEDIA_PROFILE];

/** The PRD's Individual Account table. */
describe('Personal tier ladder', () => {
  it('reaches Tier 2 with a government ID and a proof of address', async () => {
    const { service, tierSetTo } = setup(TIER_2_DOCS);
    await service.evaluateUserTier('user1');
    expect(tierSetTo()).toBe(TierLevel.TIER_2);
  });

  it('stays at Tier 1 without the proof of address', async () => {
    const { service, tierSetTo } = setup([KYCDocumentType.NIN]);
    await service.evaluateUserTier('user1');
    expect(tierSetTo()).toBe(TierLevel.TIER_1);
  });

  it('reaches Tier 3 with a face photo and a social media profile on top', async () => {
    const { service, tierSetTo } = setup([...TIER_2_DOCS, ...TIER_3_DOCS], TierLevel.TIER_2);
    await service.evaluateUserTier('user1');
    expect(tierSetTo()).toBe(TierLevel.TIER_3);
  });

  it('counts the face photo sent with the ID before the selfie was its own upload', async () => {
    const { service, tierSetTo } = setup(
      [...TIER_2_DOCS, KYCDocumentType.SOCIAL_MEDIA_PROFILE],
      TierLevel.TIER_2,
      2,
    );
    await service.evaluateUserTier('user1');
    expect(tierSetTo()).toBe(TierLevel.TIER_3);
  });

  it('needs both Tier 3 items', async () => {
    const { service, tierSetTo } = setup([...TIER_2_DOCS, KYCDocumentType.SELFIE], TierLevel.TIER_2);
    await service.evaluateUserTier('user1');
    expect(tierSetTo()).toBe(TierLevel.TIER_2);
  });

  it('no longer needs Enhanced Due Diligence or Proof of Funds', async () => {
    const { service, tierSetTo } = setup(
      [...TIER_2_DOCS, KYCDocumentType.ENHANCED_DUE_DILIGENCE, KYCDocumentType.PROOF_OF_FUNDS],
      TierLevel.TIER_2,
    );
    await service.evaluateUserTier('user1');
    expect(tierSetTo()).toBe(TierLevel.TIER_2);
  });

  it('never skips Tier 2: Tier 3 items alone do not lift a Tier 1 account', async () => {
    const { service, tierSetTo } = setup(TIER_3_DOCS);
    await service.evaluateUserTier('user1');
    expect(tierSetTo()).toBe(TierLevel.TIER_1);
  });

  it('a re-check that would lower a tier leaves it alone', async () => {
    const { service, tierSetTo } = setup([KYCDocumentType.NIN], TierLevel.TIER_3);
    await service.evaluateUserTier('user1', { onlyUpgrade: true });
    expect(tierSetTo()).toBe(TierLevel.TIER_3);
  });
});
