import { BadRequestException } from '@nestjs/common';
import { KYCService } from './kyc.service';
import { VerificationStatus } from '../schemas/kyc-document.schema';

function setup() {
  const doc = {
    _id: { toString: () => 'doc1' },
    user_id: 'user1',
    type: 'NIN',
    status: VerificationStatus.PENDING as VerificationStatus,
    rejection_reason: undefined as string | undefined,
    next_step: undefined as string | undefined,
    save: jest.fn().mockResolvedValue(undefined),
    toObject: () => ({}),
  };
  const documentModel = { findById: jest.fn().mockResolvedValue(doc), find: jest.fn().mockResolvedValue([doc]) };
  const notificationService = { enqueueNotification: jest.fn().mockResolvedValue(undefined) };
  const service = new KYCService(
    documentModel as never,
    {} as never,
    {} as never,
    notificationService as never,
    { getFileUrl: jest.fn() } as never,
  );
  jest.spyOn(service, 'evaluateUserTier').mockResolvedValue(undefined);
  return { service, doc, notificationService };
}

describe('KYC review decisions', () => {
  it('refuses a rejection with no reason', async () => {
    const { service, doc } = setup();
    await expect(
      service.reviewDocument('doc1', 'admin1', VerificationStatus.REJECTED, '  ', 'Upload again'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(doc.save).not.toHaveBeenCalled();
  });

  it('refuses a rejection that does not say what to do next', async () => {
    const { service, doc } = setup();
    await expect(
      service.reviewDocument('doc1', 'admin1', VerificationStatus.REJECTED, 'Blurry photo'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(doc.save).not.toHaveBeenCalled();
  });

  it('refuses to set a document back to pending', async () => {
    const { service } = setup();
    await expect(
      service.reviewDocument('doc1', 'admin1', VerificationStatus.PENDING),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('tells the customer why and what to do', async () => {
    const { service, doc, notificationService } = setup();
    await service.reviewDocument(
      'doc1',
      'admin1',
      VerificationStatus.REJECTED,
      'Blurry photo',
      'Upload a clear photo of the front of your ID.',
    );
    expect(doc.rejection_reason).toBe('Blurry photo');
    expect(doc.next_step).toBe('Upload a clear photo of the front of your ID.');
    expect(notificationService.enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Document Rejected',
        message:
          'Your NIN document was rejected. Reason: Blurry photo. What to do: Upload a clear photo of the front of your ID.',
      }),
    );
  });

  it('clears an old reason and next step on approval', async () => {
    const { service, doc } = setup();
    doc.rejection_reason = 'Blurry photo';
    doc.next_step = 'Upload again';
    await service.reviewDocument('doc1', 'admin1', VerificationStatus.APPROVED, 'ignored');
    expect(doc.status).toBe(VerificationStatus.APPROVED);
    expect(doc.rejection_reason).toBeUndefined();
    expect(doc.next_step).toBeUndefined();
  });

  it('checks a batch once before changing anything', async () => {
    const { service, doc } = setup();
    await expect(
      service.reviewDocumentsBatch(['doc1'], 'admin1', VerificationStatus.REJECTED, 'Blurry'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(doc.save).not.toHaveBeenCalled();
  });
});
