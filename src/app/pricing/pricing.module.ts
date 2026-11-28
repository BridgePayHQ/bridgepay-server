import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  PricingVersion,
  PricingVersionSchema,
} from './schemas/pricing-version.schema';
import { PricingService } from './pricing.service';
import {
  AdminPricingController,
  PricingController,
} from './pricing.controller';

/**
 * BridgePay's fee schedule (versions, approval, the in-memory copy every fee
 * calculation reads). Global: FeeService is provided in more than one module.
 */
@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PricingVersion.name, schema: PricingVersionSchema },
    ]),
  ],
  controllers: [AdminPricingController, PricingController],
  providers: [PricingService],
  exports: [PricingService],
})
export class PricingModule {}
