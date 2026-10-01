import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsString, Length, Matches } from 'class-validator';
import { MerchantRole } from '../schemas/merchant-user.schema';

/** The roles an owner can give. Owner itself is not handed out here. */
export const ASSIGNABLE_ROLES = [
  MerchantRole.ADMIN,
  MerchantRole.TREASURER,
  MerchantRole.APPROVER,
] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const NAME = /^[\p{L}][\p{L}\p{M}' .-]*$/u;

export class InviteStaffDto {
  @ApiProperty({ example: 'Ada' })
  @Transform(trim)
  @IsString()
  @Length(1, 50)
  @Matches(NAME, { message: 'Enter a first name using letters only' })
  first_name: string;

  @ApiProperty({ example: 'Obi' })
  @Transform(trim)
  @IsString()
  @Length(1, 50)
  @Matches(NAME, { message: 'Enter a last name using letters only' })
  last_name: string;

  @ApiProperty({ example: 'ada@gracechapel.org' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: 'Enter a valid email address' })
  email: string;

  @ApiProperty({ enum: ASSIGNABLE_ROLES, example: MerchantRole.TREASURER })
  @IsIn(ASSIGNABLE_ROLES, {
    message: 'Choose admin, treasurer or approver',
  })
  role: AssignableRole;
}

export class ChangeStaffRoleDto {
  @ApiProperty({ enum: ASSIGNABLE_ROLES, example: MerchantRole.ADMIN })
  @IsIn(ASSIGNABLE_ROLES, {
    message: 'Choose admin, treasurer or approver',
  })
  role: AssignableRole;
}
