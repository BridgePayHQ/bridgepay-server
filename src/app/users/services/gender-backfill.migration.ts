import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User, UserDocument } from '../schemas/user.schema';
import {
  SafeHavenAuditLog,
  SafeHavenAuditLogDocument,
  SafeHavenOperationType,
} from '../../audit/schemas/safehaven-audit-log.schema';
import { genderFromIdentityResponse } from '@common/utils/gender.util';

/**
 * Fills in gender for customers who have none, or whose "m"/"f" was not
 * understood and saved as OTHER: read again from the identity check
 * SafeHaven answered at sign-up (the IDENTITY_VALIDATE audit log, matched
 * by the user's safehaven_identity_id). Those logs exist from 12 May 2026;
 * customers from before then have no stored answer and stay empty.
 *
 * Runs on start-up and only touches users still missing a gender, so
 * running it again changes nothing.
 */
@Injectable()
export class GenderBackfillMigration implements OnModuleInit {
  private readonly logger = new Logger(GenderBackfillMigration.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(SafeHavenAuditLog.name)
    private readonly auditModel: Model<SafeHavenAuditLogDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      const filled = await this.run();
      if (filled > 0) this.logger.log(`Gender filled in for ${filled} user(s)`);
    } catch (err) {
      this.logger.error('Gender backfill failed', err);
    }
  }

  async run(): Promise<number> {
    const users = await this.userModel
      .find({
        safehaven_identity_id: { $nin: [null, ''] },
        $or: [
          { gender: { $exists: false } },
          { gender: null },
          { gender: '' },
          { gender: 'OTHER' },
        ],
      })
      .select('_id safehaven_identity_id')
      .lean();
    let filled = 0;
    for (const user of users) {
      const log = await this.auditModel
        .findOne({
          operation_type: SafeHavenOperationType.IDENTITY_VALIDATE,
          reference: user.safehaven_identity_id,
          outcome: 'success',
        })
        .sort({ created_at: -1 })
        .select('raw_response')
        .lean();
      const gender = genderFromIdentityResponse(log?.raw_response);
      if (!gender) continue;
      await this.userModel.updateOne({ _id: user._id }, { $set: { gender } });
      filled++;
    }
    return filled;
  }
}
