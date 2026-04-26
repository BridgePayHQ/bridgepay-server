import { Controller, Get, Version, VERSION_NEUTRAL } from '@nestjs/common';
import { Public, ResponseMessage, HateoasLinks } from './common/decorators';

@Controller()
export class AppController {
  @Get()
  @Public()
  @Version(VERSION_NEUTRAL)
  @HateoasLinks((_, req) => ({
    registration: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/register`,
      method: 'POST',
      title: 'Initiate Registration',
    },
    login: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/login/check`,
      method: 'POST',
      title: 'Login',
    },
  }))
  @ResponseMessage('BridgePay API Service is healthy')
  getHealth() {
    return {
      status: 'success',
      message: 'BridgePay API is running',
      timestamp: new Date().toISOString(),
    };
  }
}
