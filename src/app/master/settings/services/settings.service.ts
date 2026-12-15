import {
  BILL_COMMISSION_SPLIT_KEY,
  isPlaceholderSplit,
} from '../../../bills/bill-commission';
import {
  ConflictException,
  Injectable,
  OnModuleInit,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PricingService } from '../../../pricing/pricing.service';

export interface FeeTier {
  min: number;
  max: number | null;
  type: 'flat' | 'percent';
  fee: number;
}
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Setting, SettingDocument } from '../schemas/setting.schema';
import { DEFAULT_SETTINGS } from './setting.defaults';
import { Convert } from 'easy-currencies';

/** Defaults first shipped as placeholders, replaced while still untouched. */
const PLACEHOLDER_DEFAULTS: Record<string, ((value: unknown) => boolean) | undefined> = {
  [BILL_COMMISSION_SPLIT_KEY]: isPlaceholderSplit,
};

/**
 * Fees that moved to the fee schedule (15 Dec 2026): changed only on the
 * Pricing page, with a Super Admin's approval. Their old settings are kept,
 * read once to price versions approved before then.
 */
const PRICED_KEYS = new Set([
  'payment_request_fees',
  'assistant_commission_rate',
  BILL_COMMISSION_SPLIT_KEY,
]);

const movedToPricing = () =>
  new ConflictException(
    'Fees are set on the Pricing page now, and take effect once a Super Admin approves them.',
  );

@Injectable()
export class SettingsService implements OnModuleInit {
  private readonly logger = new Logger(SettingsService.name);

  constructor(
    @InjectModel(Setting.name) private readonly settingModel: Model<SettingDocument>,
    private readonly pricing: PricingService,
  ) {}

  async onModuleInit() {
    await this.syncSettings();
  }

  /**
   * Sync default settings from code to database.
   * Ensures new settings are added to the DB on startup without overwriting.
   */
  async syncSettings() {
    this.logger.log('Syncing global settings...');
    for (const defaultSetting of DEFAULT_SETTINGS) {
      const existing = await this.settingModel.findOne({ key: defaultSetting.key });
      if (!existing) {
        await this.settingModel.create(defaultSetting);
        this.logger.log(`Created default setting for key: ${defaultSetting.key}`);
        continue;
      }
      // A default that shipped as a placeholder is replaced, but only while
      // it is untouched: anything an admin set stays as it is.
      const isPlaceholder = PLACEHOLDER_DEFAULTS[defaultSetting.key];
      if (isPlaceholder?.(existing.value)) {
        await this.settingModel.updateOne(
          { _id: existing._id },
          { $set: { value: defaultSetting.value } },
        );
        this.logger.log(`Updated untouched default setting for key: ${defaultSetting.key}`);
      }
    }

    // Check for manual_rates and initialize from open market if not present
    const existingRates = await this.settingModel.findOne({ key: 'manual_rates' });
    if (!existingRates) {
      this.logger.log('Initializing default manual rates from open market...');
      try {
        const usdRate = await Convert(1).from('USD').to('NGN');
        const cadRate = await Convert(1).from('CAD').to('NGN');
        const eurRate = await Convert(1).from('EUR').to('NGN');
        const gbpRate = await Convert(1).from('GBP').to('NGN');
        const cnyRate = await Convert(1).from('CNY').to('NGN');
        
        await this.settingModel.create({
          key: 'manual_rates',
          value: {
            USD: Math.round(usdRate),
            CAD: Math.round(cadRate),
            EUR: Math.round(eurRate),
            GBP: Math.round(gbpRate),
            CNY: Math.round(cnyRate)
          }
        });
        this.logger.log('Successfully initialized manual_rates setting.');
      } catch (err) {
        this.logger.error(`Failed to fetch initial manual rates: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    this.logger.log('Settings sync complete.');
  }

  async getAllSettings(): Promise<Setting[]> {
    return this.settingModel.find().exec();
  }

  async getSettingByKey(key: string): Promise<Setting> {
    const setting = await this.settingModel.findOne({ key }).exec();
    if (!setting) {
      throw new NotFoundException(`Setting with key ${key} not found`);
    }
    return setting;
  }

  async updateSetting(key: string, value: Record<string, any>): Promise<Setting> {
    if (PRICED_KEYS.has(key)) throw movedToPricing();
    const updatedSetting = await this.settingModel.findOneAndUpdate(
      { key },
      { $set: { value } },
      { new: true, runValidators: true }
    ).exec();

    if (!updatedSetting) {
      throw new NotFoundException(`Setting with key ${key} not found`);
    }

    return updatedSetting;
  }

  async getManualRates(): Promise<Setting> {
    return this.getSettingByKey('manual_rates');
  }

  async updateManualRates(value: Record<string, any>): Promise<Setting> {
    return this.updateSetting('manual_rates', value);
  }

  /** The Payment Assistant fee tiers in force (the Pricing page). */
  getPaymentRequestFees(): Promise<FeeTier[]> {
    return Promise.resolve(
      this.pricing.current().schedule.payment_assistant.tiers,
    );
  }

  updatePaymentRequestFees(): Promise<Setting> {
    return Promise.reject(movedToPricing());
  }

  /** The assistant's share of the service fee (0–1), from the Pricing page. */
  getAssistantCommissionRate(): Promise<number> {
    return Promise.resolve(
      this.pricing.current().schedule.payment_assistant
        .assistant_commission_bps / 10_000,
    );
  }

  updateAssistantCommissionRate(): Promise<Setting> {
    return Promise.reject(movedToPricing());
  }

  async fetchOpenMarketRates(): Promise<Record<string, number>> {
    try {
      const usdRate = await Convert(1).from('USD').to('NGN');
      const cadRate = await Convert(1).from('CAD').to('NGN');
      const eurRate = await Convert(1).from('EUR').to('NGN');
      const gbpRate = await Convert(1).from('GBP').to('NGN');
      const cnyRate = await Convert(1).from('CNY').to('NGN');
      
      return {
        USD: Math.round(usdRate),
        CAD: Math.round(cadRate),
        EUR: Math.round(eurRate),
        GBP: Math.round(gbpRate),
        CNY: Math.round(cnyRate)
      };
    } catch (err) {
      this.logger.error(`Failed to fetch open market rates: ${err instanceof Error ? err.message : String(err)}`);
      throw new Error('Could not fetch open market rates at this time');
    }
  }
}
