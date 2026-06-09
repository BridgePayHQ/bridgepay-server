import { Controller, Get, Version, VERSION_NEUTRAL } from '@nestjs/common';
import { Public, ResponseMessage, HateoasLinks } from './common/decorators';
// import * as Sentry from '@sentry/nestjs';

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
  // @Get('/debug-sentry')
  // @Public()
  // getError() {
  //   // Send a log before throwing the error
  //   Sentry.logger.info('User triggered test error', {
  //     action: 'test_error_endpoint',
  //   });
  //   // Send a test metric before throwing the error
  //   Sentry.metrics.count('test_counter', 1);
  //   throw new Error('My first Sentry error!');
  // }
}
