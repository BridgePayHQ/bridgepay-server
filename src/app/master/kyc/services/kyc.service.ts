import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { KYCDocument, VerificationStatus, KYCDocumentType } from '../schemas/kyc-document.schema';
import { User, UserDocument } from '../../../users/schemas/user.schema';
import { TierLevel } from '../schemas/tier.schema';
import { NotificationService } from '../../../notifications/notification.service';
import { NotificationActivityType } from '../../../notifications/schemas/notification.schema';

@Injectable()
export class KYCService {
  private readonly logger = new Logger(KYCService.name);

  constructor(
    @InjectModel(KYCDocument.name) private readonly documentModel: Model<KYCDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly notificationService: NotificationService,
  ) {}

  async submitDocument(
    userId: string,
    type: KYCDocumentType,
    documentNumber: string,
    fileUrl: string,
  ) {
    const doc = await this.documentModel.create({
      user_id: userId,
      type,
      document_number: documentNumber,
      file_url: fileUrl,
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
    return this.documentModel.find({ user_id: userId }).sort({ createdAt: -1 });
  }

  async getPendingDocuments() {
    return this.documentModel.find({ status: VerificationStatus.PENDING }).sort({ createdAt: 1 });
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
    return doc;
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

    let newTier = TierLevel.TIER_0;

    // Logic for TIER 1 (BVN or NIN verified)
    if (docTypes.has(KYCDocumentType.BVN) || docTypes.has(KYCDocumentType.NIN)) {
      newTier = TierLevel.TIER_1;
    }

    // Logic for TIER 2 (Government ID AND Utility Bill)
    const hasGovId = [
      KYCDocumentType.PASSPORT,
      KYCDocumentType.DRIVERS_LICENSE,
      KYCDocumentType.VOTERS_CARD,
      KYCDocumentType.NIN, // NIN can count for Tier 2 too if it's the physical card/slip
    ].some(type => docTypes.has(type));

    const hasUtility = docTypes.has(KYCDocumentType.UTILITY_BILL);

    // Address verification (prerequisite for Tier 2)
    const user = await this.userModel.findOne({ id: userId });
    const oldTier = user?.tier;

    const hasPopulatedAddress = 
      user?.address?.street && 
      user?.address?.city && 
      user?.address?.state && 
      user?.address?.country;

    if (hasGovId && hasUtility && hasPopulatedAddress) {
      newTier = TierLevel.TIER_2;
    }

    if (oldTier !== newTier) {
      await this.userModel.findOneAndUpdate(
        { id: userId },
        { tier: newTier, kyc_level: String(newTier) }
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
      { id: userId },
      { tier: level, kyc_level: String(level) },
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
