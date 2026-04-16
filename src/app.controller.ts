import { Controller, Get, Version, VERSION_NEUTRAL } from '@nestjs/common';
import { Public } from './common/decorators';

@Controller()
export class AppController {
  @Get()
  @Public()
  @Version(VERSION_NEUTRAL)
  getHealth() {
    return {
      status: 'success',
      message: 'BridgePay API is running',
      timestamp: new Date().toISOString(),
    };
  }
}
