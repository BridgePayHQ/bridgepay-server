import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from '../../users/schemas/user.schema';
import {
  Referral,
  ReferralDocument,
  ReferralStatus,
} from '../../referral/schemas/referral.schema';

const RECENT_REFERRALS = 20;

type Person = Pick<User, 'firstname' | 'lastname' | 'username' | 'account_type' | 'status'> & {
  _id: Types.ObjectId;
};

function personView(person: Person | undefined, id: string) {
  return {
    id,
    name: person ? `${person.firstname ?? ''} ${person.lastname ?? ''}`.trim() || null : null,
    username: person?.username ?? null,
    /** PERSONAL or BUSINESS: a person or a company. */
    account_type: person?.account_type ?? null,
    status: person?.status ?? null,
  };
}

/**
 * Who brought a customer to BridgePay and whom they have brought, for the
 * admin customer page. Names and usernames only, never contact details.
 */
@Injectable()
export class AdminReferralsService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Referral.name) private readonly referralModel: Model<ReferralDocument>,
  ) {}

  async forUser(userId: string) {
    if (!Types.ObjectId.isValid(userId)) throw new NotFoundException('User not found');
    const user = await this.userModel
      .findById(userId)
      .select('referral_code referred_by_id referred_by_code')
      .lean();
    if (!user) throw new NotFoundException('User not found');

    const [asReferee, referrals, totals] = await Promise.all([
      this.referralModel.findOne({ referee_id: userId }).lean(),
      this.referralModel
        .find({ referrer_id: userId })
        .sort({ created_at: -1 })
        .limit(RECENT_REFERRALS)
        .lean(),
      this.referralModel.aggregate<{
        _id: null;
        total: number;
        active: number;
        earnings: number;
      }>([
        { $match: { referrer_id: userId } },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            active: {
              $sum: {
                $cond: [{ $in: ['$status', [ReferralStatus.ACTIVE, ReferralStatus.STEPPED_DOWN]] }, 1, 0],
              },
            },
            earnings: { $sum: '$total_earnings_kobo' },
          },
        },
      ]),
    ]);

    // Older sign-ups may only have the id on the user, not a referral record.
    const referrerId = asReferee?.referrer_id ?? user.referred_by_id ?? null;
    const peopleIds = [
      ...(referrerId ? [referrerId] : []),
      ...referrals.map((r) => r.referee_id),
    ].filter((id) => Types.ObjectId.isValid(id));
    const people = await this.userModel
      .find({ _id: { $in: peopleIds } })
      .select('firstname lastname username account_type status')
      .lean<Person[]>();
    const byId = new Map(people.map((p) => [String(p._id), p]));

    const summary = totals[0];
    return {
      referral_code: user.referral_code ?? null,
      referred_by: referrerId
        ? {
            ...personView(byId.get(referrerId), referrerId),
            code_used: asReferee?.referral_code ?? user.referred_by_code ?? null,
            referrer_tier: asReferee?.referrer_tier ?? null,
            referral_status: asReferee?.status ?? null,
            referred_at: asReferee?.created_at ?? null,
          }
        : null,
      referrals: {
        total: summary?.total ?? 0,
        active: summary?.active ?? 0,
        total_earnings_kobo: summary?.earnings ?? 0,
        recent: referrals.map((r) => ({
          ...personView(byId.get(r.referee_id), r.referee_id),
          referral_status: r.status,
          referred_at: r.created_at,
          activated_at: r.activated_at,
          earnings_kobo: r.total_earnings_kobo,
        })),
      },
    };
  }
}
