import { Controller, Get, Version, VERSION_NEUTRAL } from '@nestjs/common';
import { Public, ResponseMessage } from './common/decorators';

@Controller()
export class AppController {
  @Get()
  @Public()
  @Version(VERSION_NEUTRAL)
  @ResponseMessage('BridgePay API Service is healthy')
  getHealth() {
    return {
      status: 'success',
      message: 'BridgePay API is running',
      timestamp: new Date().toISOString(),
    };
  }
}
