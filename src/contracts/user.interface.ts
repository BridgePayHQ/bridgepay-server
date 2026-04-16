import { UserRole } from '../common/enums/roles.enum';
import { Permission } from '../common/enums/permissions.enum';

export interface IUserPhone {
  phone_country_code: string;
  phone_number: string;
}

export interface IUserAddress {
  street: string;
  city: string;
  state_id: string;
  country_id: string;
  postal_code?: string;
  lga_id?: string;
}

export interface IUser {
  id: string;
  sudo_id: string | null;
  maplerad_id: string | null;
  safehaven_id: string | null;
  firstname: string;
  lastname: string;
  email: string;
  dob: string;
  gender: string | null;
  phone: IUserPhone;
  address: IUserAddress;
  roles: UserRole[];
  custom_permissions?: Permission[];
  kyc_level: string | null;
  tier: number;
  is_verified: boolean;
  is_email_verified: boolean;
  created_at: Date;
  updated_at: Date;
  last_login?: Date;
}
