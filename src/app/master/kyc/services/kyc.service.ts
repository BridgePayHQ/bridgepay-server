import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { KYCDocument, VerificationStatus, KYCDocumentType } from '../schemas/kyc-document.schema';
import { User, UserDocument } from '../../../users/schemas/user.schema';
import { TierLevel } from '../schemas/tier.schema';
import { NotificationService } from '../../../notifications/notification.service';
import { NotificationActivityType } from '../../../notifications/schemas/notification.schema';
import { StorageService } from '../../../../common/storage/storage.service';

@Injectable()
export class KYCService {
  private readonly logger = new Logger(KYCService.name);

  constructor(
    @InjectModel(KYCDocument.name) private readonly documentModel: Model<KYCDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly notificationService: NotificationService,
    private readonly storageService: StorageService,
  ) {}

  private async attachFreshUrls(doc: KYCDocument): Promise<Record<string, unknown>> {
    const plain = doc.toObject() as Record<string, unknown>;
    const files = plain.files;
    if (Array.isArray(files)) {
      plain.files = await Promise.all(
        (files as Record<string, unknown>[]).map(async (f) => {
          const key = f?.key;
          return typeof key === 'string' ? { ...f, url: await this.storageService.getFileUrl(key) } : f;
        }),
      );
    }
    return plain;
  }

  private attachFreshUrlsMany(docs: KYCDocument[]): Promise<Record<string, unknown>[]> {
    return Promise.all(docs.map(d => this.attachFreshUrls(d)));
  }

  async submitDocument(
    userId: string,
    type: KYCDocumentType,
    files: Record<string, any>[],
    documentNumber?: string,
  ) {
    const doc = await this.documentModel.create({
      user_id: userId,
      type,
      document_number: documentNumber,
      files,
      status: VerificationStatus.PENDING,
    });

    this.logger.log(`Document ${type} submitted by user ${userId}`);

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.KYC,
      title: 'Document Submitted',
      message: `Your ${type} document has been submitted and is under review. We'll notify you once it has been verified.`,
      reference_id: doc._id.toString(),
      reference_type: 'kyc_document',
    });

    return doc;
  }

  async getUserDocuments(userId: string) {
    const docs = await this.documentModel.find({ user_id: userId }).sort({ createdAt: -1 });
    return this.attachFreshUrlsMany(docs);
  }

  async getPendingDocuments() {
    const docs = await this.documentModel.find({ status: VerificationStatus.PENDING }).sort({ createdAt: 1 });
    return this.attachFreshUrlsMany(docs);
  }

  async reviewDocument(documentId: string, adminId: string, status: VerificationStatus, reason?: string) {
    const doc = await this.documentModel.findById(documentId);
    if (!doc) throw new NotFoundException('Document not found');

    doc.status = status;
    doc.rejection_reason = reason;
    doc.verified_at = new Date();
    doc.verified_by = adminId;
    await doc.save();

    if (status === VerificationStatus.APPROVED) {
      await this.evaluateUserTier(doc.user_id);

      await this.notificationService.enqueueNotification({
        receiver_id: doc.user_id,
        activity_type: NotificationActivityType.KYC,
        title: 'Document Approved',
        message: `Your ${doc.type} document has been approved.`,
        reference_id: doc._id.toString(),
        reference_type: 'kyc_document',
      });
    } else if (status === VerificationStatus.REJECTED) {
      await this.notificationService.enqueueNotification({
        receiver_id: doc.user_id,
        activity_type: NotificationActivityType.KYC,
        title: 'Document Rejected',
        message: reason
          ? `Your ${doc.type} document was rejected. Reason: ${reason}`
          : `Your ${doc.type} document was rejected. Please resubmit with a clearer document.`,
        reference_id: doc._id.toString(),
        reference_type: 'kyc_document',
      });
    }

    this.logger.log(`Document ${doc.type} (${documentId}) reviewed by ${adminId}: ${status}`);
    return this.attachFreshUrls(doc);
  }

  /**
   * Recalculate user tier based on approved documents.
   */
  async evaluateUserTier(userId: string) {
    const approvedDocs = await this.documentModel.find({
      user_id: userId,
      status: VerificationStatus.APPROVED,
    });

    const docTypes = new Set(approvedDocs.map(d => d.type));

    const user = await this.userModel.findById(userId);
    const oldTier = user?.tier;

    let newTier = TierLevel.TIER_0;

    const hasAddress = !!(user?.address?.street && user?.address?.city && user?.address?.state);
    const hasProfile = !!(user?.identity_number && user?.phone?.phone_number && user?.dob && hasAddress);

    const hasGovId = [
      KYCDocumentType.PASSPORT,
      KYCDocumentType.DRIVERS_LICENSE,
      KYCDocumentType.VOTERS_CARD,
      KYCDocumentType.NIN,
    ].some(type => docTypes.has(type));
    const hasBothIdentities = docTypes.has(KYCDocumentType.BVN) && docTypes.has(KYCDocumentType.NIN);
    const hasUtility = docTypes.has(KYCDocumentType.UTILITY_BILL);
    const hasPhoto = approvedDocs.some(
      d => [KYCDocumentType.PASSPORT, KYCDocumentType.DRIVERS_LICENSE, KYCDocumentType.VOTERS_CARD, KYCDocumentType.NIN].includes(d.type) &&
        (d.files?.length ?? 0) >= 2,
    );

    const hasBusinessDocs =
      docTypes.has(KYCDocumentType.CAC_CERTIFICATE) &&
      docTypes.has(KYCDocumentType.MEMORANDUM_AND_ARTICLES) &&
      docTypes.has(KYCDocumentType.DIRECTORS_ID);

    if (hasProfile) newTier = TierLevel.TIER_1;
    if (hasProfile && hasBothIdentities && hasGovId && hasUtility && hasPhoto) newTier = TierLevel.TIER_2;
    if (hasBusinessDocs) newTier = TierLevel.BUSINESS;

    if (oldTier !== newTier) {
      await this.userModel.findOneAndUpdate(
        { _id: userId },
        { tier: newTier }
      );

      await this.notificationService.enqueueNotification({
        receiver_id: userId,
        activity_type: NotificationActivityType.KYC,
        title: 'KYC Tier Upgraded',
        message: `Congratulations! Your account has been upgraded to Tier ${newTier}. You now have higher transaction limits.`,
        metadata: { oldTier, newTier },
      });

      this.logger.log(`User ${userId} tier upgraded from ${oldTier} to Level ${newTier}`);
    } else {
      this.logger.log(`User ${userId} tier remains at Level ${newTier}`);
    }
  }

  async setTier(userId: string, level: TierLevel) {
    const user = await this.userModel.findOneAndUpdate(
      { _id: userId },
      { tier: level },
      { new: true }
    );

    if (user) {
      await this.notificationService.enqueueNotification({
        receiver_id: userId,
        activity_type: NotificationActivityType.KYC,
        title: 'KYC Tier Updated',
        message: `Your account KYC tier has been manually updated to Tier ${level}.`,
        metadata: { newTier: level },
      });
    }

    return user;
  }
}
