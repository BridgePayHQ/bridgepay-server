import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { Reflector } from '@nestjs/core';

/**
 * Metadata key for the @ResponseMessage() decorator.
 */
export const RESPONSE_MESSAGE_KEY = 'response_message';

/**
 * Decorator to set a custom success message on a controller method.
 *
 * @example
 *   @Post()
 *   @ResponseMessage('User created successfully')
 *   async create(@Body() dto: CreateUserDto) { ... }
 */
export const ResponseMessage = (message: string) =>
  Reflect.metadata(RESPONSE_MESSAGE_KEY, message);

/**
 * Standard response envelope shape.
 */
export interface ApiResponse<T = unknown> {
  status: 'success';
  message: string;
  data: T;
}

/**
 * Global interceptor that wraps all successful controller returns into:
 *   { status: "success", message: "...", data: <controller return value> }
 *
 * Register in main.ts:
 *   app.useGlobalInterceptors(new ResponseInterceptor(new Reflector()));
 */
@Injectable()
export class ResponseInterceptor<T> implements NestInterceptor<
  T,
  ApiResponse<T>
> {
  constructor(private readonly reflector: Reflector) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<ApiResponse<T>> {
    const message: string =
      this.reflector.get<string>(RESPONSE_MESSAGE_KEY, context.getHandler()) ??
      'Request successful';

    return next.handle().pipe(
      map((data: T) => ({
        status: 'success' as const,
        message,
        data,
      })),
    );
  }
}
