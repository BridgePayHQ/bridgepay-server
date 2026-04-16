import { Controller, All, NotFoundException, Req } from '@nestjs/common';
import type { Request } from 'express';

@Controller()
export class AppController {
  @All('*')
  notFound(@Req() req: Request) {
    throw new NotFoundException(`Cannot ${req.method} ${req.path}`);
  }
}
