import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Address, AddressSchema } from '@common/schemas/address.schema';
import {
  Merchant,
  MerchantSchema,
} from '@app/merchants/schemas/merchant.schema';
import { LocationsController } from './locations.controller';
import { AddressNormalisationMigration } from './address-normalisation.migration';

/**
 * Places for addresses (countries, states, LGAs, cities) and the rules that
 * turn what a customer enters into a structured address: address-places.ts.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Address.name, schema: AddressSchema },
      { name: Merchant.name, schema: MerchantSchema },
    ]),
  ],
  controllers: [LocationsController],
  providers: [AddressNormalisationMigration],
})
export class LocationsModule {}
