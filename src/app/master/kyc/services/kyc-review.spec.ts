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

describe('KYC lists for staff without review rights', () => {
  function listSetup() {
    const doc = {
      user_id: 'user1',
      toObject: () => ({
        _id: 'doc1',
        user_id: 'user1',
        type: 'PASSPORT',
        status: VerificationStatus.PENDING,
        document_number: 'A12345678',
        files: [{ key: 'kyc/id.jpg' }, { key: 'kyc/selfie.jpg' }],
      }),
    };
    const documentModel = {
      find: jest.fn().mockReturnValue({ sort: jest.fn().mockResolvedValue([doc]) }),
      paginate: jest.fn().mockResolvedValue({ docs: [doc], totalDocs: 1, page: 1, limit: 50, totalPages: 1 }),
    };
    const userModel = { find: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }) };
    const storageService = { getFileUrl: jest.fn().mockResolvedValue('https://signed.example/file') };
    const service = new KYCService(
      documentModel as never,
      userModel as never,
      {} as never,
      { enqueueNotification: jest.fn() } as never,
      storageService as never,
    );
    return { service, storageService };
  }

  it('gives Customer Support no photo links and a masked ID number', async () => {
    const { service, storageService } = listSetup();
    const [pending] = (await service.getPendingDocuments(false)) as Record<string, unknown>[];
    expect(pending.files).toEqual([]);
    expect(pending.files_count).toBe(2);
    expect(pending.document_number).not.toBe('A12345678');
    const logs = await service.getAllDocuments(1, 50, undefined, false);
    expect((logs.data[0] as Record<string, unknown>).files).toEqual([]);
    // No signed download link is even created.
    expect(storageService.getFileUrl).not.toHaveBeenCalled();
  });

  it('gives reviewers the photos', async () => {
    const { service, storageService } = listSetup();
    const [pending] = (await service.getPendingDocuments(true)) as Record<string, unknown>[];
    expect(pending.files).toHaveLength(2);
    expect(storageService.getFileUrl).toHaveBeenCalledTimes(2);
  });
});
