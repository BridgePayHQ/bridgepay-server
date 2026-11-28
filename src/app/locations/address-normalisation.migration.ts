import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Address, AddressDocument } from '@common/schemas/address.schema';
import {
  Merchant,
  MerchantDocument,
} from '@app/merchants/schemas/merchant.schema';
import { resolveAddress } from './address-places';

/**
 * Gives every address from before the place lists its codes: "lagos",
 * "Lagos State" and "LAGOS" all become Lagos (NG-LA), so reports can count
 * customers by country, state, LGA and city. What can't be matched is kept
 * as typed (tidied) and flagged for the customer to confirm.
 *
 * Runs on start-up and only touches records without a country code, so
 * running it again changes nothing.
 */
@Injectable()
export class AddressNormalisationMigration implements OnModuleInit {
  private readonly logger = new Logger(AddressNormalisationMigration.name);

  constructor(
    @InjectModel(Address.name)
    private readonly addressModel: Model<AddressDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      const people = await this.addresses();
      const businesses = await this.merchants();
      if (people.total + businesses.total > 0) {
        this.logger.log(
          `Addresses matched to the place lists: ${people.total} personal (${people.flagged} to confirm), ${businesses.total} business (${businesses.flagged} incomplete)`,
        );
      }
    } catch (err) {
      this.logger.error('Address normalisation failed', err);
    }
  }

  async addresses(): Promise<{ total: number; flagged: number }> {
    const rows = await this.addressModel
      .find({ $or: [{ country_code: { $exists: false } }, { country_code: null, needs_confirmation: { $ne: true } }] })
      .lean();
    let flagged = 0;
    for (const row of rows) {
      const { address } = resolveAddress(row, { strict: false });
      if (address.needs_confirmation) flagged++;
      await this.addressModel.updateOne({ _id: row._id }, { $set: address });
    }
    return { total: rows.length, flagged };
  }

  async merchants(): Promise<{ total: number; flagged: number }> {
    const rows = await this.merchantModel
      .find({ 'address.country_code': { $exists: false } })
      .select('address')
      .lean();
    let flagged = 0;
    for (const row of rows) {
      const { address } = resolveAddress(row.address ?? {}, { strict: false });
      if (address.needs_confirmation) flagged++;
      await this.merchantModel.updateOne(
        { _id: row._id },
        {
          $set: {
            address: {
              street: address.street,
              city: address.city,
              lga: address.lga,
              state: address.state,
              country: address.country,
              country_code: address.country_code,
              state_code: address.state_code,
              lga_code: address.lga_code,
              city_code: address.city_code,
            },
          },
        },
      );
    }
    return { total: rows.length, flagged };
  }
}
