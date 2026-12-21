import {
  BadRequestException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model, Types } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { Merchant, MerchantDocument } from '../schemas/merchant.schema';
import {
  MerchantKycDocument,
  MerchantKycDocumentDocument,
} from '../schemas/merchant-document.schema';
import { MerchantRole } from '../schemas/merchant-user.schema';
import { MerchantNotificationType } from '../schemas/merchant-notification.schema';
import { assertRole } from '../merchant-roles';
import {
  detectDocumentType,
  DocumentRequirement,
  MAX_DOCUMENT_BYTES,
  MerchantDocumentKind,
  MerchantDocumentStatus,
  overallStatus,
  requirementsFor,
} from '../documents';
import { MerchantsService } from './merchants.service';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { MerchantDocumentStore } from './merchant-document-store';

/** Who may upload or replace the organisation's documents. */
export const CAN_MANAGE_DOCUMENTS: readonly MerchantRole[] = [
  MerchantRole.OWNER,
  MerchantRole.ADMIN,
];

export interface UploadedDocumentFile {
  buffer: Buffer;
  originalname: string;
  size: number;
}

/** A document as the organisation sees it. */
export interface DocumentView {
  id: string;
  kind: MerchantDocumentKind;
  status: MerchantDocumentStatus;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  uploaded_at: Date;
  reviewed_at: Date | null;
  rejection_reason: string | null;
  next_step: string | null;
}

const view = (d: MerchantKycDocument & { _id: unknown }): DocumentView => ({
  id: String(d._id),
  kind: d.kind,
  status: d.status,
  file_name: d.file_name,
  mime_type: d.mime_type,
  size_bytes: d.size_bytes,
  uploaded_at: d.created_at,
  reviewed_at: d.reviewed_at,
  rejection_reason: d.rejection_reason,
  next_step: d.next_step ?? null,
});

/**
 * Registration documents (KYB): the organisation uploads them from
 * Settings, operations approve or reject each one in the admin app.
 * Uploading again replaces the earlier copy, which is kept for the record.
 */
@Injectable()
export class MerchantDocumentsService {
  private readonly logger = new Logger(MerchantDocumentsService.name);

  constructor(
    @InjectModel(MerchantKycDocument.name)
    private readonly documentModel: Model<MerchantKycDocumentDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    private readonly merchantsService: MerchantsService,
    private readonly notifications: MerchantNotificationsService,
    private readonly store: MerchantDocumentStore,
  ) {}

  // ─── Organisation ─────────────────────────────────────────────────────────

  async list(staffId: string) {
    const { staff, merchant } = await this.merchantsService.getContext(staffId);
    return {
      ...(await this.summary(merchant)),
      can_upload: CAN_MANAGE_DOCUMENTS.includes(staff.role),
    };
  }

  /** The required documents with the current upload (if any) of each. */
  async summary(merchant: MerchantDocument) {
    const requirements = requirementsFor(merchant.type);
    const current = await this.documentModel
      .find({
        merchant_id: merchant._id.toString(),
        status: { $ne: MerchantDocumentStatus.REPLACED },
      })
      .sort({ created_at: -1 })
      .lean();
    const documents = requirements.map((r) => {
      const doc = current.find((d) => d.kind === r.kind);
      return { ...r, document: doc ? view(doc) : null };
    });
    return {
      status: overallStatus(documents.map((d) => d.document?.status ?? null)),
      documents,
    };
  }

  async upload(
    staffId: string,
    kind: string,
    file: UploadedDocumentFile | undefined,
  ): Promise<DocumentView> {
    const { staff, merchant } = await this.merchantsService.getContext(staffId);
    assertRole(staff, CAN_MANAGE_DOCUMENTS, 'upload documents');
    const requirement = this.requirement(merchant, kind);
    if (!file || file.size === 0) {
      throw new BadRequestException('Choose a file to upload.');
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      throw new BadRequestException(
        'The file is too large. The limit is 10 MB.',
      );
    }

    // The real type from the file's bytes, not its name.
    const detected = detectDocumentType(file.buffer);
    if (!detected) {
      throw new BadRequestException(
        'Upload a PDF or a photo (JPG, PNG or WebP).',
      );
    }

    const merchantId = merchant._id.toString();
    const key = `merchant-documents/${merchantId}/${requirement.kind}-${randomUUID()}${detected.ext}`;
    await this.store.put(key, file.buffer, detected.mime);

    const document = await this.documentModel.create({
      merchant_id: merchantId,
      kind: requirement.kind,
      storage_key: key,
      file_name: this.safeName(file.originalname, requirement, detected.ext),
      mime_type: detected.mime,
      size_bytes: file.size,
      uploaded_by: staffId,
    });
    await this.documentModel.updateMany(
      {
        merchant_id: merchantId,
        kind: requirement.kind,
        _id: { $ne: document._id },
        status: { $ne: MerchantDocumentStatus.REPLACED },
      },
      { $set: { status: MerchantDocumentStatus.REPLACED } },
    );
    this.logger.log(
      `${merchant.name} uploaded ${requirement.kind} (${detected.mime}, ${file.size} bytes)`,
    );
    return view(document.toObject());
  }

  // ─── Operations ───────────────────────────────────────────────────────────

  /** Every upload, newest first, with what is still required. */
  async adminList(merchantId: string) {
    const merchant = await this.merchantModel.findById(merchantId);
    if (!merchant) throw new NotFoundException('Organisation not found');
    const [summary, history] = await Promise.all([
      this.summary(merchant),
      this.documentModel
        .find({ merchant_id: merchantId })
        .sort({ created_at: -1 })
        .limit(50)
        .lean(),
    ]);
    return {
      ...summary,
      history: history.map((d) => ({
        ...view(d),
        uploaded_by: d.uploaded_by,
        reviewed_by: d.reviewed_by,
      })),
    };
  }

  async adminFile(documentId: string) {
    const doc = await this.find(documentId);
    return {
      body: await this.store.get(doc.storage_key),
      mime_type: doc.mime_type,
      file_name: doc.file_name,
    };
  }

  async review(
    documentId: string,
    adminId: string,
    decision: 'approve' | 'reject',
    reason?: string | null,
    nextStep?: string | null,
  ): Promise<DocumentView> {
    const doc = await this.find(documentId);
    const rejecting = decision === 'reject';
    // An approved copy can still be sent back (a CAC record that turns out
    // to belong to someone else, say): the organisation is asked for a new
    // one exactly as if it had been rejected on first review.
    const revoking =
      rejecting && doc.status === MerchantDocumentStatus.APPROVED;
    if (doc.status !== MerchantDocumentStatus.IN_REVIEW && !revoking) {
      throw new CustomException(
        rejecting
          ? `This document is ${doc.status.replace('_', ' ')}, so it can’t be sent back.`
          : `This document is ${doc.status.replace('_', ' ')}, not waiting for review.`,
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }
    const why = reason?.trim() || null;
    const next = rejecting
      ? nextStep?.trim() || 'Upload a new copy from Settings → Documents.'
      : null;
    if (rejecting && !why) {
      throw new BadRequestException(
        'Say what is wrong, so the organisation can fix it.',
      );
    }

    const updated = await this.documentModel.findOneAndUpdate(
      { _id: doc._id, status: doc.status },
      {
        $set: {
          status: rejecting
            ? MerchantDocumentStatus.REJECTED
            : MerchantDocumentStatus.APPROVED,
          reviewed_by: adminId,
          reviewed_at: new Date(),
          rejection_reason: rejecting ? why : null,
          next_step: next,
        },
      },
      { new: true },
    );
    if (!updated) {
      throw new CustomException(
        'Someone else reviewed this document first.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }

    const merchant = await this.merchantModel.findById(doc.merchant_id);
    const title =
      requirementsFor(merchant?.type).find((r) => r.kind === doc.kind)?.title ??
      'Document';
    this.notifications.notify({
      merchantId: doc.merchant_id,
      type: MerchantNotificationType.ACCOUNT,
      title: revoking
        ? `New ${title.toLowerCase()} needed`
        : rejecting
          ? `${title} needs another look`
          : `${title} approved`,
      message: revoking
        ? `BridgePay needs a new copy of your ${title.toLowerCase()}: ${why}. ${next}`
        : rejecting
          ? `BridgePay couldn’t accept your ${title.toLowerCase()}: ${why}. ${next}`
          : `BridgePay checked and approved your ${title.toLowerCase()}.`,
    });
    if (revoking) {
      this.logger.warn(
        `Approved ${doc.kind} ${documentId} of merchant ${doc.merchant_id} sent back by admin ${adminId}: ${why}`,
      );
    }
    return view(updated.toObject());
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private requirement(
    merchant: MerchantDocument,
    kind: string,
  ): DocumentRequirement {
    const found = requirementsFor(merchant.type).find(
      (r) => (r.kind as string) === kind,
    );
    if (!found) {
      throw new BadRequestException(
        'That document isn’t one your organisation needs to upload.',
      );
    }
    return found;
  }

  private async find(documentId: string): Promise<MerchantKycDocumentDocument> {
    const doc = Types.ObjectId.isValid(documentId)
      ? await this.documentModel.findById(documentId)
      : null;
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }

  /** A readable name with the extension of what the file really is. */
  private safeName(
    original: string | undefined,
    requirement: DocumentRequirement,
    extension: string,
  ): string {
    const stem = (original ?? '')
      .replace(/\.[^.]*$/, '')
      .replace(/[^\w\- ]+/g, '')
      .trim()
      .slice(0, 80);
    return `${stem || requirement.title}${extension}`;
  }
}
