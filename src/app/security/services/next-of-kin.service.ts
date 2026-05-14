import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { NextOfKin, NextOfKinDocument } from '@common/schemas/next-of-kin.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { Address, AddressDocument } from '@common/schemas/address.schema';
import { UpdateNextOfKinDto } from '../dtos/next-of-kin.dto';

@Injectable()
export class NextOfKinService {
  private readonly logger = new Logger(NextOfKinService.name);

  constructor(
    @InjectModel(NextOfKin.name) private readonly nokModel: Model<NextOfKinDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Address.name) private readonly addressModel: Model<AddressDocument>,
  ) {}

  async getNextOfKin(userId: string): Promise<object | null> {
    const nok = await this.nokModel.findOne({ user_id: userId });
    if (!nok) return null;

    const address = nok.address_id
      ? await this.addressModel.findById(nok.address_id)
      : null;

    return { ...nok.toObject(), address: address?.toObject() ?? null };
  }

  async updateNextOfKin(userId: string, dto: UpdateNextOfKinDto): Promise<object> {
    let addressId: string | undefined;

    if (dto.address) {
      const existing = await this.nokModel.findOne({ user_id: userId });
      if (existing?.address_id) {
        await this.addressModel.findByIdAndUpdate(
          existing.address_id,
          { $set: { ...dto.address, country: dto.address.country ?? 'Nigeria' } },
        );
        addressId = existing.address_id;
      } else {
        const addr = await this.addressModel.create({
          ...dto.address,
          country: dto.address.country ?? 'Nigeria',
        });
        addressId = addr._id.toString();
      }
    }

    const setPayload: Record<string, unknown> = { user_id: userId };
    if (dto.firstname !== undefined) setPayload.firstname = dto.firstname;
    if (dto.lastname !== undefined) setPayload.lastname = dto.lastname;
    if (dto.relationship !== undefined) setPayload.relationship = dto.relationship;
    if (dto.phone !== undefined) setPayload.phone = dto.phone;
    if (dto.email !== undefined) setPayload.email = dto.email;
    if (addressId) setPayload.address_id = addressId;

    const nok = await this.nokModel.findOneAndUpdate(
      { user_id: userId },
      { $set: setPayload },
      { new: true, upsert: true },
    );

    // Link to User on first create
    await this.userModel.updateOne(
      { _id: userId, next_of_kin_id: null },
      { next_of_kin_id: nok._id.toString() },
    );

    this.logger.log(`Next of kin updated for user ${userId}`);

    const address = nok.address_id
      ? await this.addressModel.findById(nok.address_id)
      : null;

    return { ...nok.toObject(), address: address?.toObject() ?? null };
  }
}
