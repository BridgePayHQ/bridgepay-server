import { IsOptional, IsInt, Min, Max, IsIn } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export const ALLOWED_SORT_FIELDS = ['created_at', 'updated_at', 'amount', 'status', 'type'] as const;

/**
 * Shared pagination DTO.
 * Pass these values directly to mongoose-paginate-v2's `.paginate()` options.
 *
 * @example
 *   // In controller:
 *   @Get()
 *   async getUsers(@Query() pagination: PaginationDto) {
 *     return this.usersService.getUsers(pagination);
 *   }
 *
 *   // In service:
 *   async getUsers(pagination: PaginationDto) {
 *     return this.userModel.paginate({}, {
 *       page: pagination.page,
 *       limit: pagination.limit,
 *       sort: { [pagination.sort]: -1 },
 *     });
 *   }
 */
export class PaginationDto {
  @ApiPropertyOptional({ default: 1, description: 'Page number' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 10, description: 'Items per page' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;

  @ApiPropertyOptional({ default: 'created_at', description: 'Sort field', enum: ALLOWED_SORT_FIELDS })
  @IsOptional()
  @IsIn(ALLOWED_SORT_FIELDS)
  sort?: string = 'created_at';
}
