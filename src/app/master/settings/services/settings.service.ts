import { Injectable, OnModuleInit, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Setting, SettingDocument } from '../schemas/setting.schema';
import { DEFAULT_SETTINGS } from './setting.defaults';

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
}
