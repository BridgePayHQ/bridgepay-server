import {
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { CurrentUser, Public, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import {
  MAX_LOGO_BYTES,
  MerchantLogoService,
  UploadedLogoFile,
} from '../services/merchant-logo.service';

/** The organisation's picture: changed by the owner or an admin. */
@ApiTags('Merchant Settings')
@Controller('merchant/logo')
export class MerchantLogoController {
  constructor(private readonly logos: MerchantLogoService) {}

  @Post()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: "Change the organisation's picture (Super Admin or admin)",
    description:
      'multipart/form-data `file`: a JPG, PNG or WebP up to 5 MB; cropped square.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_LOGO_BYTES + 1, files: 1 },
    }),
  )
  @ResponseMessage('Picture updated')
  async upload(
    @CurrentUser('id') staffId: string,
    @UploadedFile() file: UploadedLogoFile | undefined,
  ) {
    return this.logos.upload(staffId, file);
  }

  @Delete()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Remove the organisation's picture (Super Admin or admin)",
  })
  @ResponseMessage('Picture removed')
  async remove(@CurrentUser('id') staffId: string) {
    return this.logos.remove(staffId);
  }

  /** The picture itself. Public like any avatar; each upload has a new name. */
  @Get(':merchantId/:file')
  @Public()
  @ApiOperation({ summary: "An organisation's picture (JPEG)" })
  async read(
    @Param('merchantId') merchantId: string,
    @Param('file') file: string,
    @Res() res: Response,
  ): Promise<void> {
    const body = await this.logos.read(merchantId, file);
    res.set({
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
    res.send(body);
  }
}
