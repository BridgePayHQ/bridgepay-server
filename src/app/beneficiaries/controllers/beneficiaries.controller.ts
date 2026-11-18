import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Request as NestRequest,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { BeneficiariesService } from '../services/beneficiaries.service';
import {
  FavouriteFromTransactionDto,
  ListBeneficiariesDto,
  SetFavouriteDto,
} from '../dtos/beneficiaries.dto';

interface AuthenticatedRequest extends Request {
  user: { id: string; email: string; roles: string[] };
}

@ApiTags('Beneficiaries')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('beneficiaries')
export class BeneficiariesController {
  constructor(private readonly beneficiaries: BeneficiariesService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Recent or favourite transfer recipients' })
  @ResponseMessage('Beneficiaries retrieved successfully')
  async list(@NestRequest() req: AuthenticatedRequest, @Query() dto: ListBeneficiariesDto) {
    return this.beneficiaries.list(req.user.id, dto);
  }

  @Post('favourites')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Favourite (or unfavourite) a transfer's recipient" })
  @ResponseMessage('Favourites updated')
  async favouriteFromTransaction(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: FavouriteFromTransactionDto,
  ) {
    return this.beneficiaries.setFavouriteFromTransaction(
      req.user.id,
      dto.transaction_id,
      dto.is_favourite ?? true,
    );
  }

  @Patch(':id/favourite')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add a beneficiary to, or remove it from, favourites' })
  @ResponseMessage('Favourites updated')
  async setFavourite(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: SetFavouriteDto,
  ) {
    return this.beneficiaries.setFavourite(req.user.id, id, dto.is_favourite);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a saved beneficiary' })
  @ResponseMessage('Beneficiary removed')
  async remove(@NestRequest() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.beneficiaries.remove(req.user.id, id);
  }
}
