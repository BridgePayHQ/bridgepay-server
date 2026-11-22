import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { IdentityRevealService } from './identity-reveal.service';

type Args = ConstructorParameters<typeof IdentityRevealService>;

describe('IdentityRevealService', () => {
  const lean = (value: unknown) => ({
    select: () => ({ lean: () => Promise.resolve(value) }),
  });
  const userModel = { findById: jest.fn() };
  const assistantModel = { findById: jest.fn() };
  const auditModel = { create: jest.fn() };
  const service = new IdentityRevealService(
    userModel as unknown as Args[0],
    assistantModel as unknown as Args[1],
    auditModel as unknown as Args[2],
  );
  const id = new Types.ObjectId().toString();
  const context = { adminId: 'admin-1', role: 'ADMIN', ipAddress: '10.0.0.1', userAgent: 'test' };

  beforeEach(() => jest.clearAllMocks());

  it('logs who looked before returning the full number', async () => {
    userModel.findById.mockReturnValue(lean({ identity_type: 'BVN', identity_number: '22312345901' }));
    auditModel.create.mockResolvedValue({});

    const result = await service.reveal('user', id, context);

    expect(result).toEqual({ identity_type: 'BVN', identity_number: '22312345901' });
    expect(auditModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'user_identity_number',
        entity_id: id,
        user_id: 'admin-1',
        ip_address: '10.0.0.1',
      }),
    );
  });

  it('shows nothing when the log cannot be written', async () => {
    userModel.findById.mockReturnValue(lean({ identity_number: '22312345901' }));
    auditModel.create.mockRejectedValue(new Error('db down'));

    await expect(service.reveal('user', id, context)).rejects.toThrow('db down');
  });

  it('reads assistants from their own collection', async () => {
    assistantModel.findById.mockReturnValue(lean({ identity_number: '12345678901' }));
    auditModel.create.mockResolvedValue({});

    await service.reveal('assistant', id, context);

    expect(userModel.findById).not.toHaveBeenCalled();
  });

  it('reports a missing or invalid id without logging', async () => {
    await expect(service.reveal('user', 'nope', context)).rejects.toBeInstanceOf(NotFoundException);
    userModel.findById.mockReturnValue(lean(null));
    await expect(service.reveal('user', id, context)).rejects.toBeInstanceOf(NotFoundException);
    expect(auditModel.create).not.toHaveBeenCalled();
  });
});
