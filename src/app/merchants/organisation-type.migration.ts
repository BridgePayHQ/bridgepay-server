import { Model } from 'mongoose';
import {
  LEGACY_ORGANISATION_TYPE_DETAILS,
  MerchantDocument,
  OrganisationType,
} from './schemas/merchant.schema';

/**
 * Moves organisations registered under the old six-value type list to
 * NON_PROFIT, keeping the old label as `type_detail`. Idempotent: a second run
 * matches nothing. Runs through the driver because the old values are no
 * longer in the schema's enum.
 */
export async function migrateLegacyOrganisationTypes(
  merchantModel: Model<MerchantDocument>,
): Promise<number> {
  let moved = 0;
  for (const [legacy, detail] of Object.entries(
    LEGACY_ORGANISATION_TYPE_DETAILS,
  )) {
    const result = await merchantModel.collection.updateMany(
      { type: legacy },
      { $set: { type: OrganisationType.NON_PROFIT, type_detail: detail } },
    );
    moved += result.modifiedCount;
  }
  return moved;
}
