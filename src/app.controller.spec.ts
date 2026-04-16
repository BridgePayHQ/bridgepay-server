import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { Request } from 'express';
import { AppController } from './app.controller';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('notFound', () => {
    it('should throw NotFoundException for unmatched routes', () => {
      const mockReq = { method: 'GET', path: '/unknown' } as unknown as Request;
      expect(() => appController.notFound(mockReq)).toThrow(NotFoundException);
    });
  });
});
