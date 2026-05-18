import {
  Body,
  Controller,
  Get,
  Delete,
  Param,
  Patch,
  UseGuards,
  Request as NestRequest,
  HttpCode,
  HttpStatus,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { SessionService } from '../services/session.service';
import { NextOfKinService } from '../services/next-of-kin.service';
import { ResponseMessage } from '@common/decorators';
import { Session } from '../schemas/session.schema';
import { UpdateNextOfKinDto } from '../dtos/next-of-kin.dto';
import { PaginationDto } from '@common/dtos/pagination.dto';

interface AuthenticatedRequest extends Request {
  user: {
    id: string;
    sid: string;
  };
}

@ApiTags('Security')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('users/security')
export class SecurityController {
  constructor(
    private readonly sessionService: SessionService,
    private readonly nextOfKinService: NextOfKinService,
  ) {}

  @Get('sessions')
  @ApiOperation({
    summary: 'List Active Sessions',
    description: 'Returns a paginated list of all active login sessions and devices for the authenticated user.',
  })
  @ResponseMessage('Sessions retrieved successfully')
  async getSessions(
    @NestRequest() req: AuthenticatedRequest,
    @Query() query: PaginationDto,
  ) {
    const userId = req.user.id;
    const currentSessionId = req.user.sid;
    const paginatedSessions = await this.sessionService.getPaginatedActiveSessions(
      userId,
      query.page || 1,
      query.limit || 10,
    );

    const docs = paginatedSessions.docs.map((session: Session) => {
      const sessionId = session._id?.toString() || '';
      return {
        id: sessionId,
        browser: session.browser,
        os: session.os,
        device: session.device,
        ip_address: session.ip_address,
        location: session.location,
        last_active: session.last_active,
        is_current: sessionId === currentSessionId,
      };
    });

    return {
      ...paginatedSessions,
      docs,
    };
  }

  @Delete('sessions/:sessionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Revoke Session',
    description: 'Terminates a specific login session. If the session is the current one, the user will be logged out.',
  })
  @ResponseMessage('Session revoked successfully')
  async revokeSession(
    @NestRequest() req: AuthenticatedRequest,
    @Param('sessionId') sessionId: string,
  ) {
    const userId = req.user.id;
    await this.sessionService.revokeSession(userId, sessionId);
    return null;
  }

  @Get('next-of-kin')
  @ApiOperation({
    summary: 'Get Next of Kin',
    description: 'Returns the next of kin details for the authenticated user.',
  })
  @ResponseMessage('Next of kin retrieved successfully')
  async getNextOfKin(@NestRequest() req: AuthenticatedRequest) {
    return this.nextOfKinService.getNextOfKin(req.user.id);
  }

  @Patch('next-of-kin')
  @ApiOperation({
    summary: 'Update Next of Kin',
    description: 'Creates or updates the next of kin for the authenticated user.',
  })
  @ResponseMessage('Next of kin updated successfully')
  async updateNextOfKin(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: UpdateNextOfKinDto,
  ) {
    return this.nextOfKinService.updateNextOfKin(req.user.id, dto);
  }
}
