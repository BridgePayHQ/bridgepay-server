import { maskIdentityNumber } from '@common/utils/mask-identity.util';
import * as moment from 'moment';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { HydratedDocument, Model } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { KYCDocument, VerificationStatus, KYCDocumentType, PROOF_OF_ADDRESS_TYPES } from '../schemas/kyc-document.schema';
import { AccountType, User, UserDocument } from '../../../users/schemas/user.schema';
import { Address, AddressDocument } from '@common/schemas/address.schema';
import { TierLevel } from '../schemas/tier.schema';
import { NotificationService } from '../../../notifications/notification.service';
import { NotificationActivityType } from '../../../notifications/schemas/notification.schema';
import { StorageService } from '../../../../common/storage/storage.service';

type KYCDocumentDoc = HydratedDocument<KYCDocument>;

@Injectable()
export class KYCService {
  private readonly logger = new Logger(KYCService.name);

  constructor(
    @InjectModel(KYCDocument.name) private readonly documentModel: PaginateModel<KYCDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Address.name) private readonly addressModel: Model<AddressDocument>,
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
    metadata?: Record<string, any>
  ) {
    this.assertProofType(type, metadata);
    if (type === KYCDocumentType.SELFIE && files && files.length > 0) {
      const user = await this.userModel.findById(userId);
      if (user && !user.profilePicture) {
        await this.userModel.updateOne({ _id: userId }, { $set: { profilePicture: files[0] } });
      }
    }

    if (
      (type === KYCDocumentType.HOME_ADDRESS ||
       type === KYCDocumentType.UTILITY_BILL ||
       type === KYCDocumentType.UTILITY_BILL_BUSINESS) &&
      metadata && metadata.street
    ) {
      const user = await this.userModel.findById(userId);
      if (user) {
        if (user.address_id) {
          await this.addressModel.findByIdAndUpdate(user.address_id, {
            street: String(metadata.street),
            city: String(metadata.city),
            state: String(metadata.state),
            lga: String(metadata.lga),
          });
        } else {
          const newAddress = await this.addressModel.create({
            street: String(metadata.street),
            city: String(metadata.city),
            state: String(metadata.state),
            lga: String(metadata.lga),
          });
          user.address_id = newAddress._id.toString();
          await user.save();
        }
      }
    }

    const doc = await this.documentModel.create({
      user_id: userId,
      type,
      document_number: documentNumber,
      files,
      metadata,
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
  async updateDocument(
    userId: string,
    documentId: string,
    type: KYCDocumentType,
    files: Record<string, any>[],
    documentNumber?: string,
    metadata?: Record<string, any>
  ) {
    this.assertProofType(type, metadata);
    const doc = await this.documentModel.findOne({ _id: documentId, user_id: userId });
    if (!doc) throw new NotFoundException('Document not found');
    
    if (doc.status === VerificationStatus.APPROVED) {
      throw new Error('Cannot update an approved document');
    }

    if (type === KYCDocumentType.SELFIE && files && files.length > 0) {
      const user = await this.userModel.findById(userId);
      if (user && !user.profilePicture) {
        await this.userModel.updateOne({ _id: userId }, { $set: { profilePicture: files[0] } });
      }
    }

    if (
      (type === KYCDocumentType.HOME_ADDRESS ||
       type === KYCDocumentType.UTILITY_BILL ||
       type === KYCDocumentType.UTILITY_BILL_BUSINESS) &&
      metadata && metadata.street
    ) {
      const user = await this.userModel.findById(userId);
      if (user) {
        if (user.address_id) {
          await this.addressModel.findByIdAndUpdate(user.address_id, {
            street: String(metadata.street),
            city: String(metadata.city),
            state: String(metadata.state),
            lga: String(metadata.lga),
          });
        } else {
          const newAddress = await this.addressModel.create({
            street: String(metadata.street),
            city: String(metadata.city),
            state: String(metadata.state),
            lga: String(metadata.lga),
          });
          user.address_id = newAddress._id.toString();
          await user.save();
        }
      }
    }

    doc.type = type;
    doc.files = files;
    // Re-sending only the files keeps what was sent with them before (the
    // proof-of-address type, a social profile, the ID number).
    doc.metadata = metadata ?? doc.metadata;
    doc.document_number = documentNumber ?? doc.document_number;
    doc.status = VerificationStatus.PENDING; // Resubmit for review
    doc.rejection_reason = undefined; // Clear previous rejection reason
    await doc.save();

    this.logger.log(`Document ${documentId} (${type}) updated by user ${userId}`);
    return doc;
  }


  /** A proof of address may say what kind it is; only the listed kinds. */
  private assertProofType(type: KYCDocumentType, metadata?: Record<string, any>) {
    if (type !== KYCDocumentType.UTILITY_BILL) return;
    const kind: unknown = metadata?.proof_type;
    if (kind === undefined || kind === null || kind === '') return;
    if (typeof kind !== 'string' || !(kind in PROOF_OF_ADDRESS_TYPES)) {
      throw new BadRequestException(
        `Choose the type of proof of address: ${Object.values(PROOF_OF_ADDRESS_TYPES).join(', ')}.`,
      );
    }
  }

  async getUserDocuments(userId: string) {
    const docs = await this.documentModel.find({ user_id: userId }).sort({ createdAt: -1 });
    return this.attachFreshUrlsMany(docs);
  }

  /**
   * A document as staff without review rights see it: whether files were
   * sent and how many, but no links to the ID photos or selfie, and the ID
   * number masked. No download links are even created.
   */
  private withoutFiles(doc: KYCDocument): Record<string, unknown> {
    const plain = doc.toObject() as Record<string, unknown>;
    const files = Array.isArray(plain.files) ? plain.files : [];
    return {
      ...plain,
      files: [],
      files_count: files.length,
      document_number: maskIdentityNumber(plain.document_number as string | undefined) ?? null,
    };
  }

  /** withFiles false: for Customer Support, who see status but not ID photos. */
  async getPendingDocuments(withFiles = true) {
    const docs = await this.documentModel.find({ status: VerificationStatus.PENDING }).sort({ createdAt: 1 });
    const docsWithUrls = withFiles
      ? await this.attachFreshUrlsMany(docs)
      : docs.map((d) => this.withoutFiles(d));
    
    // Attach user objects
    const userIds = [...new Set(docsWithUrls.map(d => String(d.user_id)))];
    const users = await this.userModel.find({ _id: { $in: userIds } }, 'firstname lastname email').lean();
    const userMap = new Map(users.map(u => [u._id.toString(), u]));

    return docsWithUrls.map(doc => ({
      ...doc,
      user: userMap.get(String(doc.user_id)) || null
    }));
  }

  async getAllDocuments(page = 1, limit = 50, status?: VerificationStatus, withFiles = true) {
    const query = status ? { status } : {};

    const result = await this.documentModel.paginate(query, {
      page,
      limit,
      sort: { createdAt: -1 },
    });

    const docsWithUrls = withFiles
      ? await this.attachFreshUrlsMany(result.docs)
      : result.docs.map((d) => this.withoutFiles(d));
    
    // Attach user objects
    const userIds = [...new Set(docsWithUrls.map(d => String(d.user_id)))];
    const users = await this.userModel.find({ _id: { $in: userIds } }, 'firstname lastname email').lean();
    const userMap = new Map(users.map(u => [u._id.toString(), u]));

    const data = docsWithUrls.map(doc => ({
      ...doc,
      user: userMap.get(String(doc.user_id)) || null
    }));

    return {
      data,
      meta: {
        total: result.totalDocs,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages,
      },
    };
  }

  async reviewDocument(
    documentId: string,
    adminId: string,
    status: VerificationStatus,
    reason?: string,
    nextStep?: string,
  ) {
    const decision = this.decision(status, reason, nextStep);
    const doc = await this.documentModel.findById(documentId);
    if (!doc) throw new NotFoundException('Document not found');

    this.applyDecision(doc, adminId, decision);
    await doc.save();
    await this.evaluateUserTier(doc.user_id);
    await this.notifyDecision(doc);

    this.logger.log(`Document ${doc.type} (${documentId}) reviewed by ${adminId}: ${status}`);
    return this.attachFreshUrls(doc);
  }

  async reviewDocumentsBatch(
    documentIds: string[],
    adminId: string,
    status: VerificationStatus,
    reason?: string,
    nextStep?: string,
  ) {
    if (!documentIds || documentIds.length === 0) return [];
    const decision = this.decision(status, reason, nextStep);

    const docs = await this.documentModel.find({ _id: { $in: documentIds } });
    if (docs.length === 0) throw new NotFoundException('No documents found');

    const updatedDocs: KYCDocument[] = [];
    const userIdsToEvaluate = new Set<string>();

    for (const doc of docs) {
      this.applyDecision(doc, adminId, decision);
      await doc.save();
      userIdsToEvaluate.add(doc.user_id);
      updatedDocs.push(doc);
      await this.notifyDecision(doc);
      this.logger.log(`Document ${doc.type} (${doc._id.toString()}) reviewed by ${adminId}: ${status}`);
    }

    for (const userId of userIdsToEvaluate) {
      await this.evaluateUserTier(userId);
    }

    return this.attachFreshUrlsMany(updatedDocs);
  }

  /**
   * A rejection must say why and what the customer should do next, so they
   * can fix it without contacting support. An approval clears both.
   */
  private decision(status: VerificationStatus, reason?: string, nextStep?: string) {
    if (status !== VerificationStatus.APPROVED && status !== VerificationStatus.REJECTED) {
      throw new BadRequestException('Choose approve or reject');
    }
    if (status === VerificationStatus.APPROVED) {
      return { status, reason: undefined, nextStep: undefined };
    }
    const why = reason?.trim();
    const next = nextStep?.trim();
    if (!why) throw new BadRequestException('Say why the document was rejected.');
    if (!next) throw new BadRequestException('Say what the customer should do next.');
    return { status, reason: why, nextStep: next };
  }

  private applyDecision(
    doc: KYCDocumentDoc,
    adminId: string,
    decision: { status: VerificationStatus; reason?: string; nextStep?: string },
  ) {
    doc.status = decision.status;
    doc.rejection_reason = decision.reason;
    doc.next_step = decision.nextStep;
    doc.verified_at = moment.utc().toDate();
    doc.verified_by = adminId;
  }

  private async notifyDecision(doc: KYCDocumentDoc) {
    const approved = doc.status === VerificationStatus.APPROVED;
    await this.notificationService.enqueueNotification({
      receiver_id: doc.user_id,
      activity_type: NotificationActivityType.KYC,
      title: approved ? 'Document Approved' : 'Document Rejected',
      message: approved
        ? `Your ${doc.type} document has been approved.`
        : `Your ${doc.type} document was rejected. Reason: ${doc.rejection_reason}. What to do: ${doc.next_step}`,
      reference_id: doc._id.toString(),
      reference_type: 'kyc_document',
    });
  }

  /**
   * Recalculate user tier based on approved documents.
   * Individual and business accounts follow separate tier ladders.
   */
  async evaluateUserTier(userId: string, options: { onlyUpgrade?: boolean } = {}) {
    const approvedDocs = await this.documentModel.find({
      user_id: userId,
      status: VerificationStatus.APPROVED,
    });

    const docTypes = new Set(approvedDocs.map(d => d.type));

    const user = await this.userModel.findById(userId);
    const oldTier = user?.tier;

    let hasAddress = false;
    if (user?.address_id) {
      const address = await this.addressModel.findById(user.address_id);
      hasAddress = !!(
        address?.street &&
        address?.city &&
        address?.state &&
        address?.lga &&
        address?.country
      );
    }

    const hasProfile = !!(user?.identity_number && user?.phone?.phone_number && user?.dob && hasAddress);

    const GOV_ID_TYPES = [
      KYCDocumentType.PASSPORT,
      KYCDocumentType.DRIVERS_LICENSE,
      KYCDocumentType.VOTERS_CARD,
      KYCDocumentType.NIN,
    ];
    const hasGovId = GOV_ID_TYPES.some(type => docTypes.has(type));
    const hasUtility = docTypes.has(KYCDocumentType.UTILITY_BILL);
    // A face photo: an approved selfie, or (sent before the selfie was its
    // own upload) an approved ID document carrying a second file.
    const hasPhoto =
      docTypes.has(KYCDocumentType.SELFIE) ||
      approvedDocs.some(d => GOV_ID_TYPES.includes(d.type) && (d.files?.length ?? 0) >= 2);

    let newTier: TierLevel;

    if (user?.account_type === AccountType.BUSINESS) {
      // ── Business ladder ──────────────────────────────────────────────────────
      const hasBvn = docTypes.has(KYCDocumentType.BVN);
      const hasBusinessUtility =
        docTypes.has(KYCDocumentType.UTILITY_BILL) ||
        docTypes.has(KYCDocumentType.UTILITY_BILL_BUSINESS);

      // Level 1: BVN + any gov ID + proof of address
      const qualifiesB1 = hasBvn && hasGovId && hasBusinessUtility;

      // Level 2: all Level 1 + business registration + TIN + ≥2 passport photos
      const hasBusinessReg = docTypes.has(KYCDocumentType.BUSINESS_REGISTRATION);
      const hasTin = docTypes.has(KYCDocumentType.TIN);
      const passportDocs = approvedDocs.filter(d => d.type === KYCDocumentType.PASSPORT);
      const hasTwoPassports =
        passportDocs.length >= 2 ||
        (passportDocs.length === 1 && (passportDocs[0].files?.length ?? 0) >= 2);
      const qualifiesB2 = qualifiesB1 && hasBusinessReg && hasTin && hasTwoPassports;

      // Level 3: all Level 2 + CAC + MEMART + Board Resolution + Directors' IDs + Reference Letter
      const qualifiesB3 =
        qualifiesB2 &&
        docTypes.has(KYCDocumentType.CAC_CERTIFICATE) &&
        docTypes.has(KYCDocumentType.MEMORANDUM_AND_ARTICLES) &&
        docTypes.has(KYCDocumentType.BOARD_RESOLUTION) &&
        docTypes.has(KYCDocumentType.DIRECTORS_ID) &&
        docTypes.has(KYCDocumentType.REFERENCE_LETTER);

      if (qualifiesB3) newTier = TierLevel.BUSINESS_3;
      else if (qualifiesB2) newTier = TierLevel.BUSINESS_2;
      else if (qualifiesB1) newTier = TierLevel.BUSINESS_1;
      else newTier = TierLevel.TIER_0;
    } else {
      // ── Individual ladder ────────────────────────────────────────────────────
      newTier = TierLevel.TIER_0;
      if (hasProfile) newTier = TierLevel.TIER_1;
      
      const hasSocialMedia = docTypes.has(KYCDocumentType.SOCIAL_MEDIA_PROFILE);

      // The PRD's Individual Account table. Every step is an admin's
      // decision: a tier is reached only when an admin has approved each of
      // its documents (and every tier below).
      // Tier 2: a government ID and a proof of address.
      const qualifiesTier2 = hasProfile && hasGovId && hasUtility;
      if (qualifiesTier2) newTier = TierLevel.TIER_2;

      // Tier 3: all of Tier 2, plus a face photo and a social media profile.
      if (qualifiesTier2 && hasPhoto && hasSocialMedia) newTier = TierLevel.TIER_3;
    }

    // A re-check after the rules changed must not take a tier away.
    if (options.onlyUpgrade && oldTier !== undefined && (newTier as number) <= oldTier) return;

    if (oldTier !== newTier) {
      await this.userModel.findOneAndUpdate(
        { _id: userId },
        { tier: newTier }
      );

      const isDowngrade = oldTier !== undefined && (newTier as number) < (oldTier);
      const title = isDowngrade ? 'KYC Tier Downgraded' : 'KYC Tier Upgraded';
      const message = isDowngrade 
        ? `Your account KYC tier has been downgraded to Tier ${newTier} due to revoked documents.`
        : `Congratulations! Your account has been upgraded to Tier ${newTier}. You now have higher transaction limits.`;

      await this.notificationService.enqueueNotification({
        receiver_id: userId,
        activity_type: NotificationActivityType.KYC,
        title,
        message,
        metadata: { oldTier, newTier },
      });

      this.logger.log(`User ${userId} tier changed from ${oldTier} to Level ${newTier}`);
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
