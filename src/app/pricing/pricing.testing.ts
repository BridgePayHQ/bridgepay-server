import { PricingService } from './pricing.service';
import { DEFAULT_SCHEDULE } from './pricing-schedule';

/**
 * For test modules: PricingService serving the code defaults as version 1,
 * without a database.
 */
export const pricingStubProvider = {
  provide: PricingService,
  useValue: { current: () => ({ version: 1, schedule: DEFAULT_SCHEDULE }) },
};
