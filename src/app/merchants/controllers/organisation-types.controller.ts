import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public, ResponseMessage } from '@common/decorators';
import {
  ORGANISATION_TYPE_OPTIONS,
  OrganisationTypeOption,
} from '../schemas/merchant.schema';

/**
 * The kinds of organisation BridgePay accepts, with display labels. Public:
 * the merchant app needs it before an account exists (registration picker)
 * and the consumer app shows the label on search results.
 */
@ApiTags('Organisations')
@Controller('organisation-types')
@Public()
export class OrganisationTypesController {
  @Get()
  @ApiOperation({ summary: 'Organisation types with display labels' })
  @ResponseMessage('Organisation types retrieved')
  list(): OrganisationTypeOption[] {
    return ORGANISATION_TYPE_OPTIONS;
  }
}
