import * as moment from 'moment';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { UAParser } from 'ua-parser-js';
import axios from 'axios';
import { Session, SessionDocument } from '../schemas/session.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';

interface IpApiResponse {
  status: string;
  city: string;
  country: string;
  message?: string;
}

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(
    @InjectModel(Session.name)
    private readonly sessionModel: PaginateModel<SessionDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  async createSession(
    userId: string,
    ip: string,
    userAgent: string,
  ): Promise<string> {
    const parser = new UAParser(userAgent);
    const browser = parser.getBrowser();
    const os = parser.getOS();
    const device = parser.getDevice();

    const browserStr = browser.name ? `${browser.name} ${browser.version || ''}`.trim() : 'Unknown Browser';
    const osStr = os.name ? `${os.name} ${os.version || ''}`.trim() : 'Unknown OS';
    const deviceStr = device.model || device.vendor || (os.name ? (os.name === 'Windows' || os.name === 'Mac OS' ? 'PC' : 'Mobile Device') : 'Unknown Device');

    let location = 'Unknown Location';
    
    // Handle localhost
    if (ip === '::1' || ip === '127.0.0.1' || ip.startsWith('192.168.') || ip.startsWith('10.')) {
      location = 'Localhost / Private Network';
    } else {
      try {
        // Use a more reliable free IP-to-location service
        const response = await axios.get<IpApiResponse>(`http://ip-api.com/json/${ip}?fields=status,city,country,message`);
        if (response.data.status === 'success') {
          location = `${response.data.city}, ${response.data.country}`;
        } else if (response.data.message) {
          this.logger.warn(`IP-API error for ${ip}: ${response.data.message}`);
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Unknown error';
        this.logger.warn(`Failed to fetch location for IP ${ip}: ${msg}`);
      }
    }

    const expiresAt = moment.utc().toDate();
    expiresAt.setDate(expiresAt.getDate() + 30);

    const existingSession = await this.sessionModel.findOne({
      user_id: userId,
      ip_address: ip,
      device: deviceStr,
      browser: browserStr,
      os: osStr,
      is_revoked: false,
    });

    if (existingSession) {
      existingSession.last_active = moment.utc().toDate();
      existingSession.expires_at = expiresAt;
      existingSession.user_agent = userAgent;
      existingSession.location = location;
      await existingSession.save();
      return existingSession._id.toString();
    }

    const session = await this.sessionModel.create({
      user_id: userId,
      ip_address: ip,
      user_agent: userAgent,
      browser: browserStr,
      os: osStr,
      device: deviceStr,
      location,
      expires_at: expiresAt,
      last_active: moment.utc().toDate(),
    });

    return session._id.toString();
  }

  async getActiveSessions(userId: string): Promise<Session[]> {
    return this.sessionModel
      .find({ user_id: userId, is_revoked: false })
      .sort({ last_active: -1 })
      .exec();
  }

  async getPaginatedActiveSessions(
    userId: string,
    page = 1,
    limit = 10,
  ) {
    return this.sessionModel.paginate(
      { user_id: userId, is_revoked: false },
      {
        page,
        limit,
        sort: { last_active: -1 },
      },
    );
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const session = await this.sessionModel.findOne({ user_id: userId, _id: sessionId });
    if (session) {
      // 1. Pull IP address from the user's trusted list
      await this.userModel.updateOne(
        { _id: userId },
        { $pull: { ip_addresses: session.ip_address } },
      );
      // 2. Fully delete the session document from the database
      await this.sessionModel.deleteOne({ _id: session._id });
    }
  }

  async revokeAllSessionsForUser(userId: string): Promise<void> {
    const sessions = await this.sessionModel.find({ user_id: userId });
    if (sessions.length === 0) return;

    await this.userModel.updateOne(
      { _id: userId },
      { $pull: { ip_addresses: { $in: sessions.map((s) => s.ip_address) } } },
    );
    await this.sessionModel.deleteMany({ user_id: userId });
  }

  async validateSession(sessionId: string): Promise<boolean> {
    const session = await this.sessionModel.findOne({
      _id: sessionId,
      is_revoked: false,
    });

    return !!session;
  }

  async updateLastActive(sessionId: string): Promise<void> {
    await this.sessionModel.updateOne(
      { _id: sessionId },
      { last_active: moment.utc().toDate() },
    );
  }
}
