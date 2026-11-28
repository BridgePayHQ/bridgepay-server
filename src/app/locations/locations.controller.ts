import { Controller, Get, Header, NotFoundException, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public, ResponseMessage } from '@common/decorators';
import {
  COUNTRIES,
  DEFAULT_COUNTRY,
  countryForForm,
  findCountry,
} from './address-places';

/**
 * The places behind every address form (the apps and the business app):
 * countries, then each country's states with their LGAs and cities where
 * BridgePay has lists. Public: the business app needs it before sign-in.
 */
@ApiTags('Locations')
@Controller('locations')
export class LocationsController {
  @Get('countries')
  @Public()
  @Header('Cache-Control', 'public, max-age=86400')
  @ApiOperation({ summary: 'Countries for addresses, with what each level is called' })
  @ResponseMessage('Countries retrieved')
  countries() {
    return COUNTRIES.map((c) => ({
      code: c.code,
      name: c.name,
      labels: c.labels,
      is_default: c.code === DEFAULT_COUNTRY,
    }));
  }

  @Get('countries/:code')
  @Public()
  @Header('Cache-Control', 'public, max-age=86400')
  @ApiOperation({
    summary:
      'A country’s states, with their LGAs and cities where there are lists (null = typed)',
  })
  @ResponseMessage('Places retrieved')
  country(@Param('code') code: string) {
    const country = findCountry(code);
    if (!country) throw new NotFoundException('Country not found');
    return countryForForm(country);
  }
}
