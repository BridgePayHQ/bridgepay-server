import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UAParser } from 'ua-parser-js';
import axios from 'axios';
import { Session, SessionDocument } from '../schemas/session.schema';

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
    private readonly sessionModel: Model<SessionDocument>,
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

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30);

    const session = await this.sessionModel.create({
      user_id: userId,
      ip_address: ip,
      user_agent: userAgent,
      browser: browserStr,
      os: osStr,
      device: deviceStr,
      location,
      expires_at: expiresAt,
      last_active: new Date(),
    });

    return session._id.toString();
  }

  async getActiveSessions(userId: string): Promise<Session[]> {
    return this.sessionModel
      .find({ user_id: userId, is_revoked: false })
      .sort({ last_active: -1 })
      .exec();
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    await this.sessionModel.updateOne(
      { user_id: userId, _id: sessionId },
      { is_revoked: true },
    );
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
      { last_active: new Date() },
    );
  }
}
