import { IUser } from './user.interface';

export const USER_SERVICE_TOKEN = 'IUserService';

export interface IUserService {
  findOne(filter: any): Promise<IUser | null>;
  findById(id: string): Promise<IUser>;
  findAll(filter?: any): Promise<IUser[]>;
  update(id: string, updateData: any): Promise<void>;
  delete(id: string): Promise<void>;
}
