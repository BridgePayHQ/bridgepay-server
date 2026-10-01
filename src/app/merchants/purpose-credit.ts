import type { Logger } from '@nestjs/common';
import type { Model } from 'mongoose';
import { PurposeStatus, type PurposeDocument } from './schemas/purpose.schema';

/**
 * Adds money to a purpose (a refund, a gift). If the purpose was deleted
 * meanwhile (a delete racing the credit), it is restored with the money in
 * it rather than leaving the money in a purpose nobody can see or spend:
 * the money stays where the ledger expects it, and the organisation sees it.
 */
export async function creditPurpose(
  purposeModel: Model<PurposeDocument>,
  purposeId: string,
  kobo: number,
  logger: Pick<Logger, 'warn'>,
): Promise<void> {
  const after = await purposeModel
    .findOneAndUpdate(
      { _id: purposeId },
      { $inc: { balance_kobo: kobo } },
      { new: true },
    )
    .select('status name merchant_id')
    .lean();
  if (after?.status === PurposeStatus.DELETED) {
    await purposeModel.updateOne(
      { _id: purposeId, status: PurposeStatus.DELETED },
      { $set: { status: PurposeStatus.ACTIVE, deleted_at: null } },
    );
    logger.warn(
      `Purpose ${purposeId} (${after.name}) of merchant ${after.merchant_id} was deleted when ${kobo} kobo came back to it; restored so the money stays visible`,
    );
  }
}
