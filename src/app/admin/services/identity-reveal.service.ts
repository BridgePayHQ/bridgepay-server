import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { Assistant, AssistantDocument } from '../../assistants/schemas/assistant.schema';
import {
  AuditActionType,
  AuditStatus,
  SystemAudit,
  SystemAuditDocument,
} from '../../audit/schemas/system-audit.schema';

export type IdentityOwner = 'user' | 'assistant';

export interface RevealContext {
  adminId: string;
  role?: string;
  ipAddress: string;
  userAgent?: string;
}

/**
 * The only way to see a full BVN or NIN. Every other staff response masks
 * it. Each reveal is recorded with who asked, when and from where, before
 * the number is returned.
 */
@Injectable()
export class IdentityRevealService {
  private readonly logger = new Logger(IdentityRevealService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Assistant.name) private readonly assistantModel: Model<AssistantDocument>,
    @InjectModel(SystemAudit.name) private readonly auditModel: Model<SystemAuditDocument>,
  ) {}

  async reveal(owner: IdentityOwner, id: string, context: RevealContext) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Not found');
    const model = (owner === 'user' ? this.userModel : this.assistantModel) as Model<{
      identity_type?: string;
      identity_number?: string;
    }>;
    const record = await model.findById(id).select('identity_type identity_number').lean();
    if (!record) throw new NotFoundException('Not found');

    // Recorded first: if the log can't be written, the number isn't shown.
    await this.auditModel.create({
      action_type: AuditActionType.READ,
      entity_type: owner === 'user' ? 'user_identity_number' : 'assistant_identity_number',
      entity_id: id,
      user_id: context.adminId,
      ip_address: context.ipAddress,
      user_agent: context.userAgent,
      status: AuditStatus.SUCCESS,
      details: 'Full BVN/NIN revealed to staff',
      metadata: { role: context.role ?? null },
    });
    this.logger.log(`Identity number of ${owner} ${id} revealed to admin ${context.adminId}`);

    return {
      identity_type: record.identity_type ?? null,
      identity_number: record.identity_number ?? null,
    };
  }
}
