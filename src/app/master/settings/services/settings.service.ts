import { isDeepStrictEqual } from 'util';
import {
  BILL_COMMISSION_SPLIT_KEY,
  LEGACY_BILL_COMMISSION_SPLIT,
} from '../../../bills/bill-commission';
import { Injectable, OnModuleInit, Logger, NotFoundException } from '@nestjs/common';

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
const LEGACY_DEFAULTS: Record<string, unknown> = {
  [BILL_COMMISSION_SPLIT_KEY]: LEGACY_BILL_COMMISSION_SPLIT,
};

const toPlain = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null));

@Injectable()
export class SettingsService implements OnModuleInit {
  private readonly logger = new Logger(SettingsService.name);

  constructor(
    @InjectModel(Setting.name) private readonly settingModel: Model<SettingDocument>,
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
      const legacy = LEGACY_DEFAULTS[defaultSetting.key];
      if (legacy !== undefined && isDeepStrictEqual(toPlain(existing.value), legacy)) {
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

  async getPaymentRequestFees(): Promise<FeeTier[]> {
    const setting = await this.getSettingByKey('payment_request_fees');
    return setting.value as FeeTier[];
  }

  async updatePaymentRequestFees(tiers: FeeTier[]): Promise<Setting> {
    const updated = await this.settingModel.findOneAndUpdate(
      { key: 'payment_request_fees' },
      { $set: { value: tiers } },
      { new: true, runValidators: true },
    ).exec();
    if (!updated) {
      throw new NotFoundException('Setting with key payment_request_fees not found');
    }
    return updated;
  }

  async getAssistantCommissionRate(): Promise<number> {
    try {
      const setting = await this.getSettingByKey('assistant_commission_rate');
      const value = setting.value as { rate?: number };
      const rate = typeof value?.rate === 'number' ? value.rate : 0.25;
      return Math.min(1, Math.max(0, rate));
    } catch {
      return 0.25;
    }
  }

  async updateAssistantCommissionRate(rate: number): Promise<Setting> {
    return this.updateSetting('assistant_commission_rate', { rate });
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
