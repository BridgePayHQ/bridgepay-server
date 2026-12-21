import { timingSafeEqual, randomBytes, createHash } from 'crypto';
import { feeKoboExpr, koboToNaira } from '@common/utils/money.util';
import { BadRequestException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { Parser } from 'json2csv';
import moment from 'moment';
import { InjectModel } from '@nestjs/mongoose';
import { Model, UpdateQuery, FilterQuery, Types } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { Admin, AdminDocument } from '../schemas/admin.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { Transaction, TransactionDocument } from '../../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { UserStatus } from '@common/enums/status.enum';
import { ColdInviteAdminDto, InviteAdminDto, UpdateAdminProfileDto } from '../dtos/admin.dto';
import {
  GetUsersDto,
  GetUserByIdQueryDto,
  UserDetailsSection,
  UserLocationsQueryDto,
  type LocationLevel,
} from '../dtos/get-users.dto';
import { GetAdminsDto } from '../dtos/get-admins.dto';
import { PlatformTransactionFiltersDto, PlatformTransactionSection, TransferTypeFilter } from '../dtos/platform-transactions.dto';
import {
  TransactionType,
  SAVINGS_TRANSACTION_TYPES,
} from '../../transactions/schemas/transaction.schema';
import { SavingsLedgerService } from '../../savings/services/savings-ledger.service';
import { Wallet, WalletDocument } from '../../wallets/schemas/wallet.schema';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import { Address, AddressDocument } from '@common/schemas/address.schema';
import { NextOfKin, NextOfKinDocument } from '@common/schemas/next-of-kin.schema';
import { UsersService } from '../../users/services/users.service';
import { MailService } from '@app/modules/mail/mail.service';
import { OtpService } from '@app/auth/services/otp.service';
import { JwtService } from '@nestjs/jwt';
import { AuthException } from '@common/exceptions/auth.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { SessionService } from '../../security/services/session.service';
import { RefreshTokenService } from '../../auth/services/refresh-token.service';
import { maskIdentityNumber, withMaskedIdentity } from '@common/utils/mask-identity.util';
import { formatAddress, tidyName } from '@app/locations/address-places';
import { escapeRegExp } from '../../../common/utils/text.util';

/**
 * A book transfer is recorded twice: the sender's DEBIT and the recipient's
 * CREDIT mirror (transfers.service confirmBookTransfer). Volume metrics count
 * only the DEBIT leg.
 */
const COMMISSION_PAYOUT_TYPES = [
  TransactionType.PAYMENT_REQUEST_COMMISSION,
  TransactionType.REFERRAL_COMMISSION,
];

/**
 * Savings moves are between a user's own wallet and their goals: not
 * customer volume, not transactions to count (plan §4.6).
 */
const NOT_SAVINGS = { type: { $nin: SAVINGS_TRANSACTION_TYPES } };

const EXCLUDE_BOOK_CREDIT_MIRROR = {
  $nor: [{ type: TransactionType.BOOK_TRANSFER, mode: 'CREDIT' }],
};

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    @InjectModel(Admin.name) private readonly adminModel: PaginateModel<AdminDocument>,
    @InjectModel(User.name) private readonly userModel: PaginateModel<UserDocument>,
    @InjectModel(Transaction.name) private readonly transactionModel: PaginateModel<TransactionDocument>,
    @InjectModel(Wallet.name) private readonly walletModel: Model<WalletDocument>,
    @InjectModel(Account.name) private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Address.name) private readonly addressModel: Model<AddressDocument>,
    @InjectModel(NextOfKin.name) private readonly nokModel: Model<NextOfKinDocument>,
    private readonly usersService: UsersService,
    private readonly configService: ConfigService,
    private readonly mailService: MailService,
    private readonly otpService: OtpService,
    private readonly jwtService: JwtService,
    private readonly sessionService: SessionService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly savingsLedger: SavingsLedgerService,
  ) {}

  async getDashboardSummary() {
    const completed = { status: TransactionStatus.COMPLETED };
    const [usersCount, txCount, volumeResult, revenueResult, commissionResult, penaltiesKobo] = await Promise.all([
      this.userModel.countDocuments(),
      this.transactionModel.countDocuments(NOT_SAVINGS),
      this.transactionModel.aggregate([
        {
          $match: {
            ...completed,
            ...EXCLUDE_BOOK_CREDIT_MIRROR,
            // Commission payouts and savings moves are internal money
            // movements, not customer volume.
            type: { $nin: [...COMMISSION_PAYOUT_TYPES, ...SAVINGS_TRANSACTION_TYPES] },
          },
        },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]) as Promise<Array<{ total: number }>>,
      // Gross revenue: BridgePay's own fees. VAT is excluded — it's collected
      // on behalf of government, not earned.
      this.transactionModel.aggregate([
        { $match: { ...completed, ...NOT_SAVINGS } },
        { $group: { _id: null, total: { $sum: feeKoboExpr('bridgepay_fee') } } }
      ]) as Promise<Array<{ total: number }>>,
      // Commissions BridgePay pays out of those fees (payment assistants and referrers).
      this.transactionModel.aggregate([
        { $match: { ...completed, type: { $in: COMMISSION_PAYOUT_TYPES } } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]) as Promise<Array<{ total: number }>>,
      // Savings early-break penalties count once BridgePay has received
      // them (completed sweeps), not when charged.
      this.savingsLedger.collectedPenaltiesKobo(),
    ]);

    const grossRevenueKobo = (revenueResult[0]?.total || 0) + penaltiesKobo;
    const commissionsKobo = commissionResult[0]?.total || 0;

    // All sums are in kobo; every value is returned in naira.
    return {
      all_users: usersCount,
      total_transactions: txCount,
      total_transactions_volume: koboToNaira(volumeResult[0]?.total || 0),
      /** Net revenue: BridgePay fees (ex-VAT) minus commissions paid out. */
      total_revenue: koboToNaira(grossRevenueKobo - commissionsKobo),
      gross_revenue: koboToNaira(grossRevenueKobo),
      commissions_paid: koboToNaira(commissionsKobo),
    };
  }

  async getDashboardAnalytics(year?: number) {
    const targetYear = year || new Date().getFullYear();
    const startDate = new Date(targetYear, 0, 1);
    const endDate = new Date(targetYear, 11, 31, 23, 59, 59, 999);

    const monthlyStats: Array<{ _id: { month: number }, total: number, success: number }> = await this.transactionModel.aggregate([
      {
        $match: {
          created_at: { $gte: startDate, $lte: endDate },
          ...NOT_SAVINGS,
        }
      },
      {
        $group: {
          _id: { month: { $month: '$created_at' } },
          total: { $sum: 1 },
          success: {
            $sum: {
              $cond: [{ $eq: ['$status', TransactionStatus.COMPLETED] }, 1, 0]
            }
          }
        }
      },
      {
        $sort: { '_id.month': 1 }
      }
    ]);

    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const analytics = Array.from({ length: 12 }, (_, i) => {
      const monthData = monthlyStats.find(s => s._id.month === i + 1);
      const total = monthData?.total || 0;
      const success = monthData?.success || 0;
      return {
        month: monthNames[i],
        success_rate: total > 0 ? (success / total) * 100 : 0
      };
    });

    return analytics;
  }

  async getAdminProfile(adminId: string) {
    const admin = await this.adminModel.findById(adminId).select('-password -login_otp -login_otp_expires_at -login_otp_attempts');
    if (!admin) {
      throw new AuthException('Admin not found', ErrorCodes.RESOURCE_NOT_FOUND);
    }
    return admin;
  }

  async updateAdminProfile(adminId: string, dto: UpdateAdminProfileDto) {
    const admin = await this.adminModel.findById(adminId);
    if (!admin) {
      throw new AuthException('Admin not found', ErrorCodes.RESOURCE_NOT_FOUND);
    }

    if (dto.firstname) admin.firstname = dto.firstname;
    if (dto.lastname) admin.lastname = dto.lastname;

    await admin.save();
    return this.getAdminProfile(adminId);
  }

  async getAdminsMetrics() {
    const [totalAdmins, activeAdmins, inactiveAdmins, rolesDistribution] = await Promise.all([
      this.adminModel.countDocuments(),
      this.adminModel.countDocuments({ status: UserStatus.ACTIVE }),
      this.adminModel.countDocuments({ status: { $ne: UserStatus.ACTIVE } }),
      this.adminModel.aggregate([
        { $group: { _id: '$role', count: { $sum: 1 } } }
      ])
    ]);

    return {
      totalAdmins,
      activeAdmins,
      inactiveAdmins,
      rolesDistribution: (rolesDistribution as Array<{ _id: string, count: number }>).reduce((acc: Record<string, number>, curr) => {
        acc[String(curr._id)] = Number(curr.count);
        return acc;
      }, {} as Record<string, number>)
    };
  }

  async getAdmins(queryDto: GetAdminsDto) {
    const { page, limit, sort, search, status, role, startDate, endDate } = queryDto;

    const query: FilterQuery<AdminDocument> = {};

    if (status) {
      query.status = status;
    }

    if (role) {
      query.role = role;
    }

    if (startDate || endDate) {
      const dateQuery: Record<string, Date> = {};
      if (startDate) dateQuery.$gte = new Date(startDate);
      if (endDate) dateQuery.$lte = new Date(endDate);
      query.created_at = dateQuery as Record<string, unknown>;
    }

    if (search) {
      const searchRegex = new RegExp(search, 'i');
      query.$or = [
        { email: searchRegex },
        { firstname: searchRegex },
        { lastname: searchRegex },
      ];
    }

    const options = {
      page: page || 1,
      limit: limit || 50,
      sort: { [sort || 'created_at']: -1 },
      select: '-password -login_otp -login_otp_expires_at -login_otp_attempts -security_otp -security_otp_expires_at -security_otp_attempts',
    };

    const result = await this.adminModel.paginate(query, options);

    return {
      admins: result.docs,
      meta: {
        total: result.totalDocs,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages,
        hasNextPage: result.hasNextPage,
        hasPrevPage: result.hasPrevPage,
      },
    };
  }

  async getAdminById(adminId: string) {
    const admin = await this.adminModel.findById(adminId).select('-password -login_otp -login_otp_expires_at -login_otp_attempts -security_otp -security_otp_expires_at -security_otp_attempts');
    if (!admin) {
      throw new AuthException('Admin not found', ErrorCodes.RESOURCE_NOT_FOUND);
    }
    return admin;
  }

  async getUsers(queryDto: GetUsersDto): Promise<{
    users: Record<string, unknown>[];
    meta: Record<string, unknown>;
  }> {
    const { page, limit, sort, search, status } = queryDto;

    const query: FilterQuery<UserDocument> = {};

    if (status) {
      query.status = status;
    }
    if (queryDto.account_type) {
      query.account_type = queryDto.account_type;
    }
    if (queryDto.tier !== undefined) {
      query.tier = Number(queryDto.tier);
    }
    if (queryDto.kyc) {
      query.is_verified =
        queryDto.kyc === 'verified' ? true : { $ne: true };
    }
    // Joined between these days, both included.
    const joined = this.joinedRange(queryDto.startDate, queryDto.endDate);
    if (joined) {
      query.created_at = joined;
    }

    // Where they live: the matching addresses, then their owners.
    const addressFilter = this.addressFilter(queryDto);
    if (addressFilter) {
      const ids = await this.addressModel
        .find(addressFilter)
        .select('_id')
        .lean();
      query.address_id = { $in: ids.map((a) => String(a._id)) };
    }

    if (search) {
      const searchRegex = new RegExp(search, 'i');
      query.$or = [
        { email: searchRegex },
        { firstname: searchRegex },
        { lastname: searchRegex },
      ];
    }

    const options = {
      page: page || 1,
      limit: limit || 50,
      sort: { [sort || 'created_at']: -1 },
    };

    const result = await this.userModel.paginate(query, options);

    // Each row's location, for the table.
    const addressIds = result.docs
      .map((u) => u.address_id)
      .filter((id): id is string => Boolean(id) && Types.ObjectId.isValid(String(id)));
    const addresses = addressIds.length
      ? await this.addressModel
          .find({ _id: { $in: addressIds } })
          .select('city lga state country city_code lga_code state_code country_code needs_confirmation')
          .lean()
      : [];
    const locationById = new Map(addresses.map((a) => [String(a._id), a]));

    return {
      users: result.docs.map((u) => {
        const a = u.address_id ? locationById.get(String(u.address_id)) : undefined;
        return {
          ...(withMaskedIdentity(u) as unknown as Record<string, unknown>),
          location: a
            ? {
                city: a.city || null,
                lga: a.lga || null,
                state: a.state || null,
                country: a.country || null,
                country_code: a.country_code ?? null,
                state_code: a.state_code ?? null,
                lga_code: a.lga_code ?? null,
                city_code: a.city_code ?? null,
                needs_confirmation: Boolean(a.needs_confirmation),
              }
            : null,
        };
      }),
      meta: {
        totalDocs: result.totalDocs,
        limit: result.limit,
        totalPages: result.totalPages,
        page: result.page,
        pagingCounter: result.pagingCounter,
        hasPrevPage: result.hasPrevPage,
        hasNextPage: result.hasNextPage,
        prevPage: result.prevPage,
        nextPage: result.nextPage,
      },
    };
  }

  /** The address query for a users-list location filter; null when none. */
  private addressFilter(q: {
    country_code?: string;
    state_code?: string;
    lga_code?: string;
    city?: string;
  }): FilterQuery<AddressDocument> | null {
    const filter: FilterQuery<AddressDocument> = {};
    if (q.country_code) filter.country_code = q.country_code.toUpperCase();
    if (q.state_code) filter.state_code = q.state_code.toUpperCase();
    if (q.lga_code) filter.lga_code = q.lga_code.toUpperCase();
    if (q.city) {
      const city = q.city.trim();
      // A code from the lists, or a typed city (whole name, any case).
      filter.$or = [
        { city_code: city.toUpperCase() },
        { city: new RegExp(`^${escapeRegExp(city)}$`, 'i') },
      ];
    }
    return Object.keys(filter).length ? filter : null;
  }

  /**
   * Customers counted by where they live, at one level (country, state, LGA
   * or city), optionally within a country / state / LGA. Places from the
   * lists are grouped by code; typed places (no list, or "Other") by their
   * name, marked `typed`. Customers with no address are counted apart.
   */
  async getUserLocations(q: UserLocationsQueryDto) {
    const level: LocationLevel = q.level ?? 'state';
    const match: Record<string, unknown> = {};
    if (q.country_code) match['a.country_code'] = q.country_code.toUpperCase();
    if (q.state_code) match['a.state_code'] = q.state_code.toUpperCase();
    if (q.lga_code) match['a.lga_code'] = q.lga_code.toUpperCase();

    const codeField = `$a.${level}_code`;
    const nameField = `$a.${level}`;
    const rows = await this.userModel.aggregate<{
      _id: { code: string | null; name: string };
      count: number;
    }>([
      {
        $addFields: {
          address_oid: {
            $convert: { input: '$address_id', to: 'objectId', onError: null, onNull: null },
          },
        },
      },
      {
        $lookup: {
          from: this.addressModel.collection.name,
          localField: 'address_oid',
          foreignField: '_id',
          as: 'a',
        },
      },
      { $unwind: { path: '$a', preserveNullAndEmptyArrays: true } },
      { $match: match },
      {
        $group: {
          _id: {
            code: { $ifNull: [codeField, null] },
            // Typed places: grouped however they were cased.
            name: {
              $cond: [
                { $ifNull: [codeField, false] },
                nameField,
                { $toLower: { $ifNull: [nameField, ''] } },
              ],
            },
          },
          count: { $sum: 1 },
        },
      },
      { $sort: { count: -1 } },
    ]);

    // Typed and coded rows for the same place can differ only in case; the
    // coded name wins for display.
    const places = rows
      .filter((r) => r._id.code || r._id.name)
      .map((r) => ({
        code: r._id.code,
        name: r._id.code ? r._id.name : tidyName(r._id.name),
        count: r.count,
        typed: !r._id.code,
      }));
    const unknown = rows
      .filter((r) => !r._id.code && !r._id.name)
      .reduce((n, r) => n + r.count, 0);
    return {
      level,
      total: rows.reduce((n, r) => n + r.count, 0),
      unknown,
      places,
    };
  }

  /** `created_at` bounds from YYYY-MM-DD (or ISO) days; the end day is whole. */
  private joinedRange(
    from?: string,
    to?: string,
  ): { $gte?: Date; $lte?: Date } | null {
    const range: { $gte?: Date; $lte?: Date } = {};
    const start = from ? new Date(from) : null;
    if (start && !isNaN(start.getTime())) range.$gte = start;
    const end = to ? new Date(to) : null;
    if (end && !isNaN(end.getTime())) {
      // A bare date means the whole of that day.
      if (/^\d{4}-\d{2}-\d{2}$/.test(to!.trim())) {
        end.setUTCHours(23, 59, 59, 999);
      }
      range.$lte = end;
    }
    return Object.keys(range).length ? range : null;
  }

  async getUsersMetrics() {
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const [total, active, inactive, suspended, deactivated, newThisMonth] = await Promise.all([
      this.userModel.countDocuments(),
      this.userModel.countDocuments({ status: UserStatus.ACTIVE }),
      this.userModel.countDocuments({ status: UserStatus.INACTIVE }),
      this.userModel.countDocuments({ status: UserStatus.SUSPENDED }),
      this.userModel.countDocuments({ status: UserStatus.DEACTIVATED }),
      this.userModel.countDocuments({ created_at: { $gte: startOfMonth } }),
    ]);

    return { total, active, inactive, suspended, deactivated, newThisMonth };
  }

  async getPlatformTransactions(query: PlatformTransactionFiltersDto) {
    const { section = PlatformTransactionSection.BANK_TRANSFERS, transfer_type, mode, bill_type, page, limit, sort, from, to, status, currency } = query;

    if (section === PlatformTransactionSection.PAYMENT_REQUESTS) {
      return {
        transactions: [],
        metrics: {
          totalVolumeProcessed: 0,
          totalTransactions: 0,
          successfulTransactions: 0,
          balance: 0,
          revenueGenerated: 0,
        },
        meta: {
          totalDocs: 0, limit, totalPages: 0, page, pagingCounter: 0,
          hasPrevPage: false, hasNextPage: false, prevPage: null, nextPage: null
        }
      };
    }

    const filterQuery: FilterQuery<TransactionDocument> = {};

    if (from || to) {
      const dateFilter: { $gte?: Date; $lte?: Date } = {};
      if (from) dateFilter.$gte = new Date(from);
      if (to) {
        const toDate = new Date(to);
        toDate.setHours(23, 59, 59, 999);
        dateFilter.$lte = toDate;
      }
      filterQuery.created_at = dateFilter;
    }

    if (status) {
      filterQuery.status = status;
    }

    if (currency) {
      filterQuery.currency_code = currency;
    }

    if (section === PlatformTransactionSection.BANK_TRANSFERS) {
      if (transfer_type === TransferTypeFilter.NIP) {
        filterQuery.type = TransactionType.BANK_TRANSFER;
      } else if (transfer_type === TransferTypeFilter.BOOK) {
        filterQuery.type = TransactionType.BOOK_TRANSFER;
      } else {
        filterQuery.type = { $in: [TransactionType.BANK_TRANSFER, TransactionType.BOOK_TRANSFER] };
      }

      if (mode) {
        filterQuery.mode = mode;
      }
    } else if (section === PlatformTransactionSection.CARD_PAYMENTS) {
      filterQuery.type = TransactionType.CARD;
    } else if (section === PlatformTransactionSection.BILLS) {
      filterQuery.type = TransactionType.BILL_PAYMENT;
      if (bill_type) filterQuery['meta.bill_type'] = bill_type;
    }
    // Bills carry no fee: BridgePay's revenue is its share of SafeHaven's commission.
    const revenueExpr =
      section === PlatformTransactionSection.BILLS
        ? { $ifNull: ['$meta.bill_bridgepay_share_kobo', 0] }
        : feeKoboExpr('bridgepay_fee');

    const [aggregation, result] = await Promise.all([
      this.transactionModel.aggregate<{ _id: string | null; totalCount: number; successfulCount: number; totalVolume: number; totalRevenue: number }>([
        // Savings rows stay in the list but out of the counts and volume.
        { $match: filterQuery.type ? filterQuery : { ...filterQuery, ...NOT_SAVINGS } },
        {
          $group: {
            _id: null,
            totalCount: { $sum: 1 },
            successfulCount: {
              $sum: { $cond: [{ $in: ['$status', [TransactionStatus.COMPLETED, 'successful', 'success']] }, 1, 0] }
            },
            totalVolume: {
              $sum: {
                $cond: [
                  { $in: ['$status', [TransactionStatus.COMPLETED, 'successful', 'success']] },
                  {
                    $cond: [
                      { $and: [{ $eq: ['$type', TransactionType.BOOK_TRANSFER] }, { $eq: ['$mode', 'CREDIT'] }] },
                      0, // mirror leg of a book transfer — already counted on the DEBIT side
                      { $add: ['$amount', feeKoboExpr('total_bridgepay')] },
                    ],
                  },
                  0
                ]
              }
            },
            totalRevenue: {
              $sum: {
                $cond: [
                  { $in: ['$status', [TransactionStatus.COMPLETED, 'successful', 'success']] },
                  revenueExpr,
                  0
                ]
              }
            }
          }
        }
      ]),
      this.transactionModel.paginate(filterQuery, {
        page,
        limit,
        sort: sort ? { [sort]: -1 } : { created_at: -1 },
      })
    ]);

    const metrics = aggregation[0] || { totalCount: 0, successfulCount: 0, totalVolume: 0, totalRevenue: 0 };

    const userIds = [...new Set(result.docs.map(t => t.user_id))];
    const users = await this.userModel.find({ _id: { $in: userIds } }).select('firstname lastname');
    const userMap = new Map(users.map(u => [u._id.toString(), u]));

    const mappedDocs = result.docs.map(doc => {
      const tx = doc.toObject();
      const user = userMap.get(tx.user_id);
      return {
        ...tx,
        user: user ? { firstname: user.firstname, lastname: user.lastname } : null
      };
    });

    return {
      transactions: mappedDocs,
      metrics: {
        totalVolumeProcessed: koboToNaira(metrics.totalVolume),
        totalTransactions: metrics.totalCount,
        successfulTransactions: metrics.successfulCount,
        balance: 0, // Mocked as 0 for now
        revenueGenerated: koboToNaira(metrics.totalRevenue),
      },
      meta: {
        totalDocs: result.totalDocs,
        limit: result.limit,
        totalPages: result.totalPages,
        page: result.page,
        pagingCounter: result.pagingCounter,
        hasPrevPage: result.hasPrevPage,
        hasNextPage: result.hasNextPage,
        prevPage: result.prevPage,
        nextPage: result.nextPage,
      }
    };
  }

  async getTransactionById(transactionId: string) {
    const transaction = await this.transactionModel.findById(transactionId);
    if (!transaction) {
      throw new AuthException('Transaction not found', ErrorCodes.RESOURCE_NOT_FOUND);
    }
    
    const user = await this.userModel.findById(transaction.user_id).select('firstname lastname email phone account_type is_verified');
    
    return {
      ...transaction.toObject(),
      user: user ? {
        firstname: user.firstname,
        lastname: user.lastname,
        email: user.email,
        phone: user.phone,
        account_type: user.account_type,
        is_verified: user.is_verified,
      } : null,
    };
  }

  async getAdminTransactionMetrics(userId: string, filters: GetUserByIdQueryDto) {
    const query: FilterQuery<TransactionDocument> = { 
      user_id: userId,
    };

    if (filters.from || filters.to) {
      const dateFilter: { $gte?: Date; $lte?: Date } = {};
      if (filters.from) dateFilter.$gte = new Date(filters.from);
      if (filters.to) {
        const toDate = new Date(filters.to);
        toDate.setHours(23, 59, 59, 999);
        dateFilter.$lte = toDate;
      }
      query.created_at = dateFilter;
    }

    if (filters.type) {
      query.type = filters.type;
    }
    
    // Support filtering metrics by specific transaction status
    if (filters.status) {
      query.status = filters.status;
    }

    const aggregation = await this.transactionModel.aggregate<{ _id: string; totalCount: number; totalVolume: number }>([
      { $match: query.type ? query : { ...query, ...NOT_SAVINGS } },
      {
        $group: {
          _id: '$status',
          totalCount: { $sum: 1 },
          totalVolume: {
            $sum: {
              $cond: [
                { $in: ['$status', [TransactionStatus.COMPLETED, 'successful', 'success']] },
                // Both operands in kobo (fee was previously added in naira,
                // undercounting fees 100x after the / 100 below).
                { $add: ['$amount', feeKoboExpr('total_bridgepay')] },
                0
              ]
            }
          }
        }
      }
    ]);

    let totalTransactions = 0;
    let totalVolume = 0;
    let pendingTransactions = 0;
    const totalPaymentRequests = 0; // default to 0 as feature is not built

    aggregation.forEach((stat) => {
      totalTransactions += stat.totalCount;
      totalVolume += stat.totalVolume;
      if (stat._id === String(TransactionStatus.PENDING) || stat._id === String(TransactionStatus.PROCESSING)) {
        pendingTransactions += stat.totalCount;
      }
    });

    return {
      totalTransactions,
      totalVolume: koboToNaira(totalVolume),
      pendingTransactions,
      totalPaymentRequests,
    };
  }

  async getUserDetails(userId: string, query: GetUserByIdQueryDto) {
    const section = query.section || UserDetailsSection.ACCOUNT_INFO;
    
    const user = await this.userModel.findById(userId).select('+transaction_pin');
    if (!user) {
      throw new AuthException('User not found', ErrorCodes.RESOURCE_NOT_FOUND);
    }

    if (section === UserDetailsSection.ACCOUNT_INFO) {
      const [address, nok] = await Promise.all([
        user.address_id ? this.addressModel.findById(user.address_id) : null,
        this.nokModel.findOne({ user_id: userId }),
      ]);
      
      return {
        basic_information: {
          fullName: `${user.firstname || ''} ${user.lastname || ''}`.trim() || 'N/A',
          username: user.username || 'N/A',
          dob: user.dob || 'N/A',
          phone: user.phone ? `${user.phone.phone_country_code || ''} ${user.phone.phone_number || ''}`.trim() : 'N/A',
          gender: user.gender || 'N/A',
        },
        account_information: {
          userId: user._id.toString(),
          accountStatus: user.status,
          accountType: user.account_type,
          registrationDate: user.created_at,
          /** KYC tier level (0 = none yet), as the KYC service set it. */
          tier: typeof user.tier === 'number' ? user.tier : 0,
        },
        kyc_verification: {
          bvnStatus: user.is_verified ? 'Verified' : 'Unverified',
          idType: user.identity_type || 'N/A',
          idNumber: maskIdentityNumber(user.identity_number) ?? 'N/A',
          verificationStatus: user.is_verified ? 'Approved' : 'Pending',
        },
        address_information: {
          country: address?.country || user.nationality || 'N/A',
          state: address?.state || 'N/A',
          lga: address?.lga || 'N/A',
          city: address?.city || 'N/A',
          street: address?.street || 'N/A',
          formatted: formatAddress(address),
          needs_confirmation: Boolean(address?.needs_confirmation),
        },
        security_settings: {
          hasTransactionPin: !!user.transaction_pin,
          emailVerified: user.is_email_verified,
        },
        preferences: {
          mailSupport: user.notification_preferences?.email_enabled ?? false,
          productNotifications: user.notification_preferences?.product_updates ?? false,
          alertNotifications: user.notification_preferences?.transaction_alerts ?? false,
        },
        employment_information: {
          employmentStatus: user.employment_status || 'Not specified',
          nextOfKinId: nok ? nok._id.toString() : 'Not set',
        }
      };
    }

    if (section === UserDetailsSection.BANK_INFO) {
      const [wallet, account, saved] = await Promise.all([
        this.walletModel.findOne({ user_id: userId }),
        this.accountModel.findOne({ user_id: userId }),
        this.savingsLedger.savedBreakdown(userId),
      ]);

      return {
        account_name: account?.name || 'N/A',
        account_no: account?.account_number || 'N/A',
        bank_name: account?.bank || 'N/A',
        currency: wallet?.currency_code || 'NGN',
        /**
         * Available (spendable) = master − saved − held − owed. May be
         * negative: SafeHaven holds less than savings + holds + owed.
         */
        balance: wallet ? koboToNaira(wallet.balance) : 0,
        /** SafeHaven's balance for the sub-account (copied by the last sync). */
        master_balance: koboToNaira(wallet?.master_balance ?? 0),
        master_synced_at: wallet?.master_synced_at ?? null,
        /** In savings goals; part of the same SafeHaven account, not spendable. */
        saved_balance: koboToNaira(
          wallet?.ledger_initialised_at ? (wallet.saved_kobo ?? 0) : saved.total_saved_kobo,
        ),
        saved_flexible: koboToNaira(saved.flexible_kobo),
        saved_locked: koboToNaira(saved.fixed_kobo),
        /** Outgoing payments SafeHaven hasn't confirmed yet. */
        held_balance: koboToNaira(wallet?.held_kobo ?? 0),
        /** BridgePay fees and penalties in the sub-account, not yet swept. */
        owed_balance: koboToNaira(wallet?.owed_kobo ?? 0),
        /** = master (everything in the SafeHaven sub-account). */
        total_balance: koboToNaira(
          wallet?.ledger_initialised_at
            ? (wallet.master_balance ?? 0)
            : (wallet?.balance ?? 0) + saved.total_saved_kobo,
        ),
        ledger_initialised: Boolean(wallet?.ledger_initialised_at),
        date_opening: String(account?.get('createdAt') || account?.get('created_at') || 'N/A'),
      };
    }

    if (section === UserDetailsSection.TRANSACTIONS) {
      const [adminMetrics, list] = await Promise.all([
        this.getAdminTransactionMetrics(userId, query),
        this.usersService.getFilteredTransactions(userId, query),
      ]);

      return {
        transactions: list.transactions,
        metrics: adminMetrics,
        meta: list.meta,
      };
    }

    throw new AuthException('Invalid section requested', ErrorCodes.VALIDATION_ERROR);
  }

  async suspendUser(userId: string) {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    
    await this.userModel.updateOne(
      { _id: userId },
      { $set: { status: UserStatus.SUSPENDED } }
    );
    return { success: true, message: 'User suspended successfully' };
  }

  async deactivateUser(userId: string) {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    
    await this.userModel.updateOne(
      { _id: userId },
      { 
        $set: { 
          status: UserStatus.DEACTIVATED, 
          is_deactivated: true, 
          deactivated_at: new Date() 
        } 
      }
    );
    return { success: true, message: 'User deactivated successfully' };
  }

  async activateUser(userId: string) {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    // Once the purge job has anonymised the record there is nothing left to
    // restore — the PII is gone and the email has been released for re-use.
    if (user.purged_at) {
      throw new BadRequestException(
        'This account was permanently deleted and cannot be restored.',
      );
    }

    // Restoring also cancels any pending user-initiated deletion.
    await this.userModel.updateOne(
      { _id: userId },
      {
        $set: {
          status: UserStatus.ACTIVE,
          is_deactivated: false,
        },
        $unset: { deactivated_at: 1, deletion_scheduled_for: 1 },
      },
    );
    return { success: true, message: 'User activated successfully' };
  }

  async suspendAdmin(adminId: string) {
    const admin = await this.adminModel.findById(adminId);
    if (!admin) {
      throw new UnauthorizedException('Admin not found');
    }
    
    await this.adminModel.updateOne(
      { _id: adminId },
      { $set: { status: UserStatus.SUSPENDED } }
    );
    return { success: true, message: 'Admin suspended successfully' };
  }

  async deactivateAdmin(adminId: string) {
    const admin = await this.adminModel.findById(adminId);
    if (!admin) {
      throw new UnauthorizedException('Admin not found');
    }
    
    await this.adminModel.updateOne(
      { _id: adminId },
      { 
        $set: { 
          status: UserStatus.DEACTIVATED, 
          is_deactivated: true, 
          deactivated_at: new Date() 
        } 
      }
    );
    return { success: true, message: 'Admin deactivated successfully' };
  }

  async activateAdmin(adminId: string) {
    const admin = await this.adminModel.findById(adminId);
    if (!admin) {
      throw new UnauthorizedException('Admin not found');
    }
    
    await this.adminModel.updateOne(
      { _id: adminId },
      { 
        $set: { 
          status: UserStatus.ACTIVE, 
          is_deactivated: false 
        },
        $unset: { deactivated_at: 1 } 
      }
    );
    return { success: true, message: 'Admin activated successfully' };
  }

  async coldInviteAdmin(dto: ColdInviteAdminDto) {
    const adminSecret = this.configService.get<string>('ADMIN_SECRET');
    if (!adminSecret) {
      throw new UnauthorizedException('Admin bootstrapping is not configured');
    }
    // Hash both values to equal length before comparing to prevent timing attacks
    const expected = createHash('sha256').update(adminSecret).digest();
    const received = createHash('sha256').update(dto.secret).digest();
    if (!timingSafeEqual(expected, received)) {
      throw new UnauthorizedException('Invalid admin secret');
    }

    return this.createAdminInvitation(dto);
  }

  async inviteAdmin(dto: InviteAdminDto) {
    return this.createAdminInvitation(dto);
  }

  private async createAdminInvitation(dto: Omit<ColdInviteAdminDto, 'secret'>) {
    const existing = await this.adminModel.findOne({
      email: dto.email.toLowerCase(),
    });
    if (existing) {
      throw new AuthException(
        'A user with this email already exists.',
        ErrorCodes.RESOURCE_ALREADY_EXISTS,
      );
    }

    const tempPassword = randomBytes(16).toString('base64url').slice(0, 20);
    const hashedPassword = await bcrypt.hash(tempPassword, 10);

    const admin = await this.adminModel.create({
      firstname: dto.firstname,
      lastname: dto.lastname,
      email: dto.email.toLowerCase(),
      password: hashedPassword,
      role: dto.role,
      status: UserStatus.INVITED,
    });

    // Send invitation email
    await this.mailService.sendMail({
      from: this.configService.get<string>('MAIL_FROM', 'noreply@bridgepay.com.ng'),
      to: dto.email,
      subject: 'Welcome to BridgePay Admin Portal',
      html: `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Welcome to BridgePay Portal</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Rethink+Sans:ital,wght@0,400..800;1,400..800&display=swap" rel="stylesheet">
  <style>
    body, table, td, p, a, li, h1, h2, h3, h4, h5, h6, div, span, strong {
      font-family: 'Rethink Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f7;font-family:'Rethink Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f7;padding:40px 0;">
    <tr>
      <td align="center">
        <table width="100%" max-width="580" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);border:1px solid #eef0f3;">
          <!-- Top Accent -->
          <tr>
            <td style="background-color:#6c63ff;height:6px;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          
          <!-- Header -->
          <tr>
            <td style="padding:32px 40px 16px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:24px;width:auto;display:block;" />
                  </td>
                  <td style="vertical-align:middle;">
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;line-height:24px;margin-bottom:2px;">BridgePay</div>
                    <div style="font-size:11px;color:#6c63ff;font-weight:700;text-transform:uppercase;letter-spacing:1px;line-height:1;">🛡️ Administrative Invitation</div>
                  </td>
                </tr>
              </table>
              <div style="border-bottom:1px dashed #e5e5ed;margin-top:20px;height:0;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:16px 40px 24px 40px;">
              <h2 style="margin:0 0 16px;color:#1a1a2e;font-size:20px;font-weight:700;">Welcome to BridgePay, ${dto.firstname}!</h2>
              <p style="margin:0 0 20px 0;font-size:15px;color:#4f4f66;line-height:1.6;font-weight:400;">
                You have been officially invited to join the BridgePay Admin Portal as an administrator with the role of <strong style="color:#1a1a2e;text-transform:capitalize;">${dto.role}</strong>.
              </p>

              <!-- Credentials Box -->
              <div style="background-color:#f5f3ff;border:1px dashed #d1c4e9;border-radius:12px;padding:24px;margin:28px 0;text-align:center;">
                <div style="font-size:11px;color:#88889d;font-weight:600;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Your Temporary Password</div>
                <div style="font-size:28px;font-weight:800;letter-spacing:1.5px;color:#6c63ff;font-family:monospace;word-break:break-all;">${tempPassword}</div>
                <div style="font-size:12px;color:#88889d;margin-top:12px;font-weight:500;">
                  Copy this temporary password to log in and set up your permanent secure credentials.
                </div>
              </div>

              <!-- CTA Button -->
              <div style="text-align:center;margin:32px 0;">
                <a href="https://vault.bridgepay.com.ng" target="_blank"
                   style="display:inline-block;background-color:#6c63ff;color:#ffffff;padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px;box-shadow:0 2px 6px rgba(108,99,255,0.25);">
                  Login to Admin Portal
                </a>
              </div>

              <div style="background-color:#fffdf6;border:1px solid #ffeeba;border-radius:8px;padding:16px;margin-bottom:24px;">
                <p style="margin:0;font-size:13px;color:#856404;line-height:1.6;font-weight:500;">
                  🔒&nbsp; <strong>Security Warning:</strong> For maximum account safety, you are required to change your temporary password immediately upon your first login. Do not share this email or credential.
                </p>
              </div>

              <p style="margin:0;font-size:13px;color:#a3a3bb;line-height:1.5;">
                If you did not request or expect this administrative invitation, you can safely ignore this email.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:24px 40px;background-color:#f9f9fb;border-top:1px solid #eef0f3;text-align:center;">
              <p style="margin:0 0 12px 0;font-size:12px;color:#88889d;line-height:1.8;">
                &#x2709;&nbsp; Email: <a href="mailto:support@bridgepay.com.ng" style="color:#6c63ff;text-decoration:none;font-weight:500;">support@bridgepay.com.ng</a><br>
                &#x1F4DE;&nbsp; Support (Calls & WhatsApp): <a href="https://wa.me/2349133820885" style="color:#6c63ff;text-decoration:none;font-weight:500;">+234 913 382 0885</a>
              </p>
              <p style="margin:0;font-size:12px;color:#a3a3bb;line-height:1.5;">
                Copyright &copy; ${new Date().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `,
    });

    this.logger.log(`Admin invited successfully: ${dto.email}`);
    return admin;
  }

  // ─── Authentication Flow ───────────────────────────────────────────────────

  async checkAdminIdentity(identity: string) {
    const admin = await this.findAdminByIdentity(identity);
    if (!admin) {
      throw new AuthException(
        'No admin account found with this identity.',
        ErrorCodes.RESOURCE_NOT_FOUND,
      );
    }
    return { exists: true };
  }

  async authenticateAdmin(identity: string, password: string) {
    const admin = await this.findAdminByIdentity(identity, true, true);
    if (!admin) {
      throw new AuthException(
        'Invalid email or password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    const isMatch = await bcrypt.compare(password, admin.password);
    if (!isMatch) {
      throw new AuthException(
        'Invalid email or password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    if (
      admin.status === UserStatus.SUSPENDED ||
      admin.status === UserStatus.DEACTIVATED
    ) {
      throw new AuthException(
        'Your account is currently disabled. Please contact the super admin.',
        ErrorCodes.UNAUTHORIZED,
      );
    }

    const has_login_code = !!admin.login_code;

    if (!has_login_code) {
      const otp = this.otpService.generate();
      const expiresAt = this.otpService.expiresAt();

      await this.adminModel.updateOne(
        { _id: admin._id },
        { login_otp: otp, login_otp_expires_at: expiresAt },
      );

      await this.otpService.sendEmailVerification(admin.email, otp);
      this.logger.log(`Admin Login OTP triggered for ${admin.email}`);
    }

    return { has_login_code };
  }

  async requestLoginOtp(identity: string, password?: string): Promise<void> {
    const admin = await this.findAdminByIdentity(identity, true, true);
    if (!admin) {
      throw new AuthException('Invalid request.', ErrorCodes.INVALID_CREDENTIALS);
    }
    
    // We optionally verify password if it's required for security, but usually identity is enough here since it's step 2
    // If password provided, verify it.
    if (password) {
      const isMatch = await bcrypt.compare(password, admin.password);
      if (!isMatch) throw new AuthException('Invalid credentials.', ErrorCodes.INVALID_CREDENTIALS);
    }

    const otp = this.otpService.generate();
    const expiresAt = this.otpService.expiresAt();

    await this.adminModel.updateOne(
      { _id: admin._id },
      { login_otp: otp, login_otp_expires_at: expiresAt },
    );

    await this.otpService.sendEmailVerification(admin.email, otp);
    this.logger.log(`Admin Login OTP requested and sent to ${admin.email}`);
  }

  async verifyAdminMfa(identity: string, method: 'login_code' | 'otp', code: string, ipAddress?: string, userAgent?: string) {
    const admin = await this.findAdminByIdentity(identity, false, true);
    if (!admin) {
      throw new AuthException(
        'Invalid request.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    if (method === 'otp') {
      if (!admin.login_otp || admin.login_otp !== code) {
        const attempts = (admin.login_otp_attempts ?? 0) + 1;
        if (attempts >= 5) {
          await this.adminModel.updateOne(
            { _id: admin._id },
            { $unset: { login_otp: 1, login_otp_expires_at: 1 }, $set: { login_otp_attempts: 0 } },
          );
          throw new AuthException(
            'Too many incorrect OTP attempts. Please request a new code.',
            ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
          );
        }
        await this.adminModel.updateOne({ _id: admin._id }, { $set: { login_otp_attempts: attempts } });
        throw new AuthException('Incorrect OTP.', ErrorCodes.INVALID_CREDENTIALS);
      }

      if (this.otpService.isExpired(admin.login_otp_expires_at!)) {
        throw new AuthException('OTP has expired.', ErrorCodes.TOKEN_EXPIRED);
      }
    } else if (method === 'login_code') {
      if (!admin.login_code) {
        throw new AuthException('Login code is not set for this account.', ErrorCodes.UNAUTHORIZED);
      }
      
      const isMatch = await bcrypt.compare(code, admin.login_code);
      if (!isMatch) {
        const attempts = (admin.login_code_attempts ?? 0) + 1;
        if (attempts >= 5) {
          await this.adminModel.updateOne({ _id: admin._id }, { $set: { login_code_attempts: attempts } });
          throw new AuthException('Too many incorrect login code attempts.', ErrorCodes.UNAUTHORIZED);
        }
        await this.adminModel.updateOne({ _id: admin._id }, { $set: { login_code_attempts: attempts } });
        throw new AuthException('Incorrect login code.', ErrorCodes.INVALID_CREDENTIALS);
      }
    } else {
      throw new AuthException('Invalid verification method.', ErrorCodes.VALIDATION_ERROR);
    }

    const updateData: UpdateQuery<AdminDocument> = {
      $unset: { login_otp: 1, login_otp_expires_at: 1 },
      $set: { last_login: new Date(), login_otp_attempts: 0, login_code_attempts: 0 },
    };

    if (ipAddress && (!admin.ip_addresses || !admin.ip_addresses.includes(ipAddress))) {
      updateData.$addToSet = { ip_addresses: ipAddress };
    }

    if (admin.status === UserStatus.INVITED) {
      (updateData.$set as Record<string, unknown>).status = UserStatus.ACTIVE;
    }

    await this.adminModel.updateOne({ _id: admin._id }, updateData);

    const accessToken = this.jwtService.sign({
      sub: admin._id.toString(),
      email: admin.email,
      roles: [admin.role],
    });

    const sessionId = await this.sessionService.createSession(
      admin._id.toString(),
      ipAddress || 'Unknown',
      userAgent || 'Unknown',
    );

    await this.refreshTokenService.revokeAllForSession(sessionId);

    const refreshToken = await this.refreshTokenService.createRefreshToken(
      admin._id.toString(),
      sessionId,
    );

    this.logger.log(`Admin logged in: ${admin.email}`);

    return {
      accessToken,
      refreshToken,
      admin: {
        id: admin._id.toString(),
        email: admin.email,
        firstname: admin.firstname,
        lastname: admin.lastname,
        role: admin.role,
        status:
          admin.status === UserStatus.INVITED ? UserStatus.ACTIVE : admin.status,
        is_first_login: admin.is_first_login,
        has_login_code: !!admin.login_code,
      },
    };
  }

  async rotateAdminRefreshToken(rawToken: string) {
    const { newRawToken, userId, sessionId } = await this.refreshTokenService.rotateRefreshToken(rawToken);
    const admin = await this.adminModel.findById(userId);
    if (!admin) {
      throw new UnauthorizedException('Admin not found');
    }
    if (admin.status === UserStatus.DEACTIVATED) {
      throw new UnauthorizedException(
        'Your account has been deactivated. Please contact support for assistance.',
      );
    }
    if (admin.status === UserStatus.SUSPENDED) {
      throw new UnauthorizedException(
        'Your account has been suspended. Please contact support for assistance.',
      );
    }
    const accessToken = this.jwtService.sign({
      sub: admin._id.toString(),
      email: admin.email,
      roles: [admin.role],
      sid: sessionId,
    });
    return { accessToken, newRawToken };
  }

  async logoutAdmin(rawToken: string) {
    if (rawToken) {
      await this.refreshTokenService.revokeRefreshToken(rawToken);
    }
  }

  private async findAdminByIdentity(
    identity: string,
    includePassword = false,
    includeOtp = false,
  ): Promise<AdminDocument | null> {
    const query = {
      email: identity.toLowerCase(),
    };

    const dbQuery = this.adminModel.findOne(query);
    const selections: string[] = [];
    if (includePassword) selections.push('+password');
    if (includeOtp) selections.push('+login_otp', '+login_otp_expires_at', '+login_otp_attempts', '+login_code', '+login_code_attempts', '+is_first_login');

    if (selections.length > 0) dbQuery.select(selections.join(' '));
    return dbQuery.exec();
  }

  // ─── Password Management ──────────────────────────────────────────────────

  async initiatePasswordReset(email: string): Promise<void> {
    const admin = await this.adminModel.findOne({
      email: email.toLowerCase(),
    });

    if (!admin) {
      this.logger.warn(`Admin Password reset attempted for non-existent email: ${email}`);
      return;
    }

    const otp = this.otpService.generate();
    const expiresAt = this.otpService.expiresAt();

    await this.adminModel.updateOne(
      { _id: admin._id },
      {
        security_otp: otp,
        security_otp_expires_at: expiresAt,
      },
    );

    // Send password reset OTP
    await this.otpService.sendEmailVerification(admin.email, otp);
    this.logger.log(`Admin Password reset OTP sent to ${admin.email}`);
  }

  async resetPassword(
    email: string,
    otp: string,
    password: string,
  ): Promise<void> {
    const admin = await this.adminModel
      .findOne({ email: email.toLowerCase() })
      .select('+security_otp +security_otp_expires_at +security_otp_attempts');

    if (!admin) {
      throw new AuthException('User not found', ErrorCodes.RESOURCE_NOT_FOUND);
    }

    if (!admin.security_otp || admin.security_otp !== otp) {
      const attempts = (admin.security_otp_attempts ?? 0) + 1;
      if (attempts >= 5) {
        await this.adminModel.updateOne(
          { _id: admin._id },
          { $unset: { security_otp: 1, security_otp_expires_at: 1 }, $set: { security_otp_attempts: 0 } },
        );
        throw new AuthException(
          'Too many incorrect OTP attempts. Please request a new code.',
          ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
        );
      }
      await this.adminModel.updateOne({ _id: admin._id }, { $set: { security_otp_attempts: attempts } });
      throw new AuthException('Incorrect OTP.', ErrorCodes.INVALID_CREDENTIALS);
    }

    if (this.otpService.isExpired(admin.security_otp_expires_at!)) {
      throw new AuthException('OTP has expired.', ErrorCodes.TOKEN_EXPIRED);
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    await this.adminModel.updateOne(
      { _id: admin._id },
      {
        password: hashedPassword,
        $unset: { security_otp: 1, security_otp_expires_at: 1 },
        $set: { security_otp_attempts: 0 },
      },
    );

    this.logger.log(`Admin Password reset successful for ${admin.email}`);

    // Send an email notifying the admin of the password reset
    await this.mailService.sendMail({
      from: this.configService.get<string>('MAIL_FROM', 'noreply@bridgepay.com.ng'),
      to: admin.email,
      subject: 'BridgePay Admin Password Reset Successful',
      html: `
      <div style="font-family: sans-serif; padding: 20px;">
        <h2>Password Reset Successful</h2>
        <p>Your BridgePay admin account password has been reset successfully.</p>
        <p style="color: red;"><strong>Security Warning:</strong> If you did not request this, please contact the Super Admin immediately.</p>
      </div>`,
    });
  }

  async changePassword(
    adminId: string,
    oldPassword: string,
    newPassword: string,
  ): Promise<void> {
    const admin = await this.adminModel
      .findById(adminId)
      .select('+password');

    if (!admin) {
      throw new AuthException('Admin not found', ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const isMatch = await bcrypt.compare(oldPassword, admin.password);
    if (!isMatch) {
      throw new AuthException(
        'Incorrect old password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    await this.adminModel.updateOne(
      { _id: admin._id },
      { password: hashedPassword, is_first_login: false },
    );

    this.logger.log(`Password changed for admin ${adminId}`);

    // Send an email notifying the admin of the password change
    await this.mailService.sendMail({
      from: this.configService.get<string>('MAIL_FROM', 'noreply@bridgepay.com.ng'),
      to: admin.email,
      subject: 'BridgePay Admin Password Changed',
      html: `
      <div style="font-family: sans-serif; padding: 20px;">
        <h2>Password Changed</h2>
        <p>Your BridgePay admin account password has been changed successfully.</p>
        <p style="color: red;"><strong>Security Warning:</strong> If you did not make this change, please contact the Super Admin immediately.</p>
      </div>`,
    });
  }

  async setLoginCode(adminId: string, code: string): Promise<void> {
    const admin = await this.adminModel.findById(adminId);
    if (!admin) {
      throw new AuthException('Admin not found', ErrorCodes.RESOURCE_NOT_FOUND);
    }
    const hashedCode = await bcrypt.hash(code, 10);
    await this.adminModel.updateOne(
      { _id: admin._id },
      { login_code: hashedCode }
    );
    this.logger.log(`Login code set for admin ${adminId}`);
  }

  async changeLoginCode(adminId: string, oldCode: string, newCode: string): Promise<void> {
    const admin = await this.adminModel.findById(adminId).select('+login_code');
    if (!admin) {
      throw new AuthException('Admin not found', ErrorCodes.RESOURCE_NOT_FOUND);
    }
    
    if (!admin.login_code) {
      throw new AuthException('Login code is not set. Please set it first.', ErrorCodes.VALIDATION_ERROR);
    }

    const isMatch = await bcrypt.compare(oldCode, admin.login_code);
    if (!isMatch) {
      throw new AuthException('Incorrect old login code.', ErrorCodes.INVALID_CREDENTIALS);
    }

    const hashedCode = await bcrypt.hash(newCode, 10);
    await this.adminModel.updateOne(
      { _id: admin._id },
      { login_code: hashedCode }
    );
    this.logger.log(`Login code updated for admin ${adminId}`);
  }

  async exportUsersAsCSV(query: GetUsersDto) {
    const { status, startDate, endDate, search } = query;
    const filter: Record<string, any> = {};

    if (status) {
      filter.status = status;
    }

    if (startDate || endDate) {
      const createdAtFilter: Record<string, Date> = {};
      if (startDate) {
        createdAtFilter.$gte = new Date(startDate);
      }
      if (endDate) {
        createdAtFilter.$lte = new Date(endDate);
      }
      filter.created_at = createdAtFilter;
    }

    if (search) {
      filter.$or = [
        { email: { $regex: search, $options: 'i' } },
        { firstname: { $regex: search, $options: 'i' } },
        { lastname: { $regex: search, $options: 'i' } },
      ];
    }

    const users = await this.userModel.find(filter).lean();

    if (!users || users.length === 0) {
      return {
        csv: '',
        filename: 'users.csv',
      };
    }

    const fields = [
      { label: 'User ID', value: '_id' },
      { label: 'Email', value: 'email' },
      { label: 'First Name', value: 'firstname' },
      { label: 'Last Name', value: 'lastname' },
      { label: 'Phone', value: (row: Record<string, unknown>) => (row.phone as Record<string, string>)?.phone_number || '' },
      { label: 'Status', value: 'status' },
      { label: 'Identity Type', value: 'identity_type' },
      {
        label: 'Identity Number',
        value: (row: Record<string, unknown>) =>
          maskIdentityNumber(row.identity_number as string | undefined) ?? '',
      },
      { label: 'Nationality', value: 'nationality' },
      {
        label: 'Created At',
        value: (row: Record<string, unknown>) =>
          row.created_at ? moment(row.created_at).toISOString() : '',
      },
    ];

    try {
      const parser = new Parser({ fields: fields.map((f) => f.label) });
      const mapped = users.map((row: unknown) => {
        const out: Record<string, unknown> = {};
        const typedRow = row as Record<string, unknown>;
        for (const field of fields) {
          let val =
            typeof field.value === 'function'
              ? field.value(typedRow)
              : typedRow[field.value];
          if (val === null || typeof val === 'undefined') val = '';
          out[field.label] = val;
        }
        return out;
      });
      const csv = parser.parse(mapped);
      return {
        csv,
        filename: `bridgepay_users_${moment().format('YYYYMMDD_HHmmss')}.csv`,
      };
    } catch (err) {
      this.logger.error('Error parsing CSV', err);
      throw new Error('Failed to export users as CSV');
    }
  }
}
