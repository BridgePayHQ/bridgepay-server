### Backend Coding Style Guide (NestJS + TypeScript)

This document defines how to implement **modules**, **controllers**, **services**, **DTOs**, **exceptions**, and **global response/error handling** in the BridgePay server. It can be handed directly to any AI agent or developer as canonical implementation instructions.

---

## Overall Architecture

- **Stack**: NestJS 11 + TypeScript + Mongoose + MongoDB.
- **Layers**:
  - **Modules**: Feature boundaries — each module owns its controller, service, DTOs, schemas, and repository.
  - **Controllers**: Translate HTTP requests into service calls. Decorated with route metadata. **Must be thin.**
  - **Services**: Contain all business logic. Injected via NestJS Dependency Injection.
  - **Repositories** _(optional)_: Encapsulate raw Mongoose queries when complexity warrants it.
  - **DTOs**: Validate incoming data using `class-validator` decorators.
  - **Schemas**: Mongoose schema definitions with `@Schema()` decorator.
- **Responses**:
  - All successful responses are automatically wrapped by the `ResponseInterceptor` into:
    ```json
    { "status": "success", "message": "...", "data": { ... } }
    ```
  - Controllers simply `return` data — **never** use `res.json()` or `res.send()` directly.
- **Pagination**:
  - Use `mongoose-paginate-v2` for `.paginate()` queries.
  - Use `mongoose-aggregate-paginate-v2` for aggregation pipelines.
  - These plugins return the full pagination envelope:
    ```json
    {
      "docs": [...],
      "totalDocs": 264,
      "limit": 10,
      "page": 1,
      "totalPages": 27,
      "pagingCounter": 1,
      "hasPrevPage": false,
      "hasNextPage": true,
      "prevPage": null,
      "nextPage": 2
    }
    ```
  - **No manual pagination helpers needed.** Pass `{ page, limit }` to `.paginate()` and return its result directly.
- **Errors**:
  - Use NestJS built-in exceptions (`NotFoundException`, `BadRequestException`, etc.) for simple cases.
  - Use custom `BaseException` subclasses for domain-specific errors with `ErrorCodes`.
  - The global `AppExceptionFilter` catches everything and formats a consistent error response.
- **Async**:
  - Use `async/await` everywhere.
  - Do **not** manually `try/catch` in controllers just to format errors. Let exceptions bubble to the global filter.

---

## Directory Structure

```
src/
├── common/                          # Shared code used across all modules
│   ├── decorators/                  # @CurrentUser, @Public, @Roles, @RequirePermissions
│   ├── dtos/                        # PaginationDto and shared DTOs
│   ├── enums/                       # UserRole, Permission
│   ├── exceptions/                  # BaseException, ErrorCodes, AppExceptionFilter
│   ├── guards/                      # JwtGuard, RolesGuard
│   ├── interceptors/                # ResponseInterceptor
│   ├── schemas/                     # Shared base schemas
│   └── http/                        # External API clients (SafeHaven, Sudo, Maplerad)
├── config/                          # App configuration (env, logger, mailer)
├── database/                        # Seeds, migrations
├── templates/                       # Email templates
├── app/
│   ├── app.module.ts                # Root module
│   ├── auth/                        # Auth feature module
│   │   ├── auth.module.ts
│   │   ├── controllers/
│   │   │   └── auth.controller.ts
│   │   ├── services/
│   │   │   └── auth.service.ts
│   │   ├── dtos/
│   │   │   └── auth.dto.ts
│   │   ├── schemas/
│   │   ├── guards/
│   │   │   └── jwt.guard.ts
│   │   └── strategies/
│   │       └── jwt.strategy.ts
│   ├── users/                       # Users feature module
│   │   ├── users.module.ts
│   │   ├── controllers/
│   │   ├── services/
│   │   ├── dtos/
│   │   ├── schemas/
│   │   └── repositories/           # Optional: complex query logic
│   └── ...                          # Other feature modules
└── main.ts                          # Bootstrap (Swagger, CORS, global pipes/filters/interceptors)
```

---

## Modules

**File location**: `src/app/<feature>/<feature>.module.ts`

**Pattern**:

```typescript
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UsersController } from './controllers/users.controller';
import { UsersService } from './services/users.service';
import { User, UserSchema } from './schemas/user.schema';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
  ],
  controllers: [UsersController],
  providers: [UsersService],
  exports: [UsersService], // Export if other modules need this service
})
export class UsersModule {}
```

**Conventions**:

- One module per feature domain.
- Import other modules via `imports` — **never** import services cross-module directly.
- Export services that other modules legitimately need.
- Register schemas with `MongooseModule.forFeature()` inside the feature module.

---

## Controllers

**File location**: `src/app/<feature>/controllers/<feature>.controller.ts`

**Responsibilities**:

- Accept HTTP requests via NestJS decorators (`@Get()`, `@Post()`, `@Patch()`, `@Delete()`).
- Extract data using parameter decorators (`@Body()`, `@Param()`, `@Query()`, `@CurrentUser()`).
- Call the appropriate **service** method.
- Return the result — the `ResponseInterceptor` handles wrapping.
- Do **not**:
  - Access Mongoose models directly.
  - Contain business logic or calculations.
  - Manually format response objects with `{ status, message }`.
  - Use `@Res()` unless streaming files.

**Pattern**:

```typescript
import { Controller, Get, Post, Body, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { UsersService } from '../services/users.service';
import { CurrentUser } from '@common/decorators';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { UpdateUserDto }  from '../dtos/update-user.dto';
import { PaginationDto } from '@common/dtos/pagination.dto';
import { UserDocument } from '../schemas/user.schema';

@ApiTags('Users')
@Controller('users')
@UseGuards(JwtGuard)
@ApiBearerAuth()
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('profile')
  @ApiOperation({ summary: 'Get current user profile' })
  async getProfile(@CurrentUser() user: UserDocument) {
    return this.usersService.getProfile(user.id);
  }

  @Get()
  @ApiOperation({ summary: 'List all users' })
  async getUsers(@Query() pagination: PaginationDto) {
    return this.usersService.getUsers(pagination);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update user' })
  async updateUser(
    @Param('id') id: string,
    @Body() updateUserDto: UpdateUserDto,
  ) {
    return this.usersService.updateUser(id, updateUserDto);
  }
}
```

**Controller conventions**:

- **Decorators order**: `@ApiTags` → `@Controller` → `@UseGuards` → `@ApiBearerAuth` on the class.
- **Method decorators order**: `@HttpMethod()` → `@ApiOperation` → `@Roles` → `@RequirePermissions`.
- **Constructor injection**: Always use `private readonly` for injected services.
- **No try/catch**: Let exceptions propagate to the global filter.
- **Swagger**: Every controller must have `@ApiTags` and every method must have `@ApiOperation`.

---

## Services

**File location**: `src/app/<feature>/services/<feature>.service.ts`

**Responsibilities**:

- Own **all business logic** and domain rules.
- Orchestrate model queries, external API calls, and cross-service operations.
- Return plain data — **never** format HTTP responses.
- Do **not**:
  - Know about Express `Request`, `Response`, or NestJS `@Res()`.
  - Import controllers or HTTP-layer code.

**Pattern**:

```typescript
import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { PaginateModel } from 'mongoose';
import { User, UserDocument } from '../schemas/user.schema';
import { UpdateUserDto } from '../dtos/update-user.dto';
import { PaginationDto } from '@common/dtos/pagination.dto';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectModel(User.name) private userModel: PaginateModel<UserDocument>,
  ) {}

  async getProfile(userId: string) {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return user;
  }

  async getUsers(pagination: PaginationDto) {
    // mongoose-paginate-v2 handles everything
    return this.userModel.paginate(
      {}, // query filter
      { page: pagination.page, limit: pagination.limit, sort: { createdAt: -1 } },
    );
  }

  async updateUser(userId: string, data: UpdateUserDto) {
    const user = await this.userModel.findByIdAndUpdate(userId, data, { new: true });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return user;
  }
}
```

**Service conventions**:

- **Logger**: Every service gets `private readonly logger = new Logger(ServiceName.name)`.
- **Model injection**: Use `@InjectModel()` with `PaginateModel<T>` type for paginated models.
- **Errors**: Throw NestJS built-in exceptions for standard cases. Use `BaseException` subclasses for domain-specific errors with `ErrorCodes`.
- **Performance**: Use `Promise.all()` for independent async operations.
- **No raw `console.log`**: Use `this.logger.log()`, `.warn()`, `.error()`, `.debug()`.

---

## Schemas (Mongoose)

**File location**: `src/app/<feature>/schemas/<feature>.schema.ts`

**Pattern**:

```typescript
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import * as mongoosePaginate from 'mongoose-paginate-v2';

export type UserDocument = User & Document;

@Schema({ timestamps: true })
export class User {
  @Prop({ required: true, unique: true })
  email: string;

  @Prop({ required: true })
  name: string;

  @Prop({ type: String, enum: ['active', 'inactive'], default: 'active' })
  status: string;
}

export const UserSchema = SchemaFactory.createForClass(User);

// Attach pagination plugin
UserSchema.plugin(mongoosePaginate);
```

**Schema conventions**:

- Always attach `mongoose-paginate-v2` plugin on schemas that need listing endpoints.
- Use `{ timestamps: true }` to auto-generate `createdAt` / `updatedAt`.
- Define the `Document` type alias (e.g., `UserDocument`) for use in services.
- Use `@Prop({ type: ... })` to be explicit about complex types.

---

## DTOs & Validation

**File location**: `src/app/<feature>/dtos/<feature>.dto.ts`

**Pattern**:

```typescript
import { IsString, IsEmail, IsOptional, MinLength, IsEnum } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateUserDto {
  @ApiProperty({ example: 'john@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'John Doe' })
  @IsString()
  @MinLength(2)
  name: string;

  @ApiPropertyOptional({ example: '+2348012345678' })
  @IsOptional()
  @IsString()
  phone?: string;
}
```

**Shared pagination DTO** (`src/common/dtos/pagination.dto.ts`):

```typescript
import { IsOptional, IsInt, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class PaginationDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;

  @ApiPropertyOptional({ example: 'createdAt' })
  @IsOptional()
  @IsString()
  sort?: string = 'createdAt';
}
```

**DTO conventions**:

- Every DTO property needs `@ApiProperty` or `@ApiPropertyOptional` for Swagger docs.
- Use `class-validator` decorators for validation — NestJS `ValidationPipe` enforces them globally.
- Use `@Type(() => Number)` from `class-transformer` for query parameters (they arrive as strings).
- Keep DTOs in the feature's `dtos/` directory. Shared DTOs go in `src/common/dtos/`.

---

## Exceptions & Error Handling

### Exception hierarchy

```
HttpException (NestJS built-in)
└── BaseException (our base — adds errorCode + details)
    ├── AuthException
    ├── ValidationException
    ├── ProviderException
    └── DatabaseException
```

### ErrorCodes enum

Located at `src/common/exceptions/error-codes.enum.ts`:

```typescript
export enum ErrorCodes {
  // Authentication (1xxx)
  UNAUTHORIZED = 1001,
  INVALID_CREDENTIALS = 1002,
  TOKEN_EXPIRED = 1003,
  INSUFFICIENT_PERMISSIONS = 1004,

  // Validation (2xxx)
  VALIDATION_ERROR = 2001,
  INVALID_INPUT = 2002,

  // Resource (3xxx)
  RESOURCE_NOT_FOUND = 3001,
  RESOURCE_ALREADY_EXISTS = 3002,
  RESOURCE_CONFLICT = 3003,

  // Provider (4xxx)
  PROVIDER_ERROR = 4001,
  PROVIDER_UNAVAILABLE = 4002,

  // Transaction (5xxx)
  TRANSACTION_FAILED = 5001,
  INSUFFICIENT_FUNDS = 5002,

  // System (9xxx)
  INTERNAL_SERVER_ERROR = 9001,
  DATABASE_ERROR = 9002,
  UNEXPECTED_ERROR = 9999,
}
```

### Global exception filter (`AppExceptionFilter`)

Registered globally in `main.ts`. Catches **all** exceptions and maps them:

```json
{
  "statusCode": 404,
  "code": 3001,
  "message": "User not found",
  "timestamp": "2026-04-14T12:34:56.789Z",
  "path": "/users/123"
}
```

- Stack traces included only in development.
- Validation pipe errors (arrays) are reshaped into `{ validationErrors: [...] }`.

### Usage in services

```typescript
// Simple — use NestJS built-in:
throw new NotFoundException('User not found');
throw new BadRequestException('Invalid amount');

// Domain-specific — use custom exception:
throw new ProviderException(
  'SafeHaven transfer failed',
  ErrorCodes.PROVIDER_ERROR,
  'safehaven',
  'transferFunds',
  { transactionId: '...' },
);
```

**Exception conventions**:

- **Services throw** — controllers never catch.
- Use **NestJS built-in exceptions** for standard HTTP errors (400, 401, 403, 404, 409).
- Use **custom exceptions** when you need `ErrorCodes` or provider/transaction metadata.
- **Never** call `res.status().json()` manually for errors.

---

## Response Format (HATEOAS)

BridgePay follows **HATEOAS** (Hypermedia as the Engine of Application State). Every successful response includes a `_links` object that tells the client what it can do next, eliminating the need to hard-code URIs on the frontend.

### Envelope shape

```json
{
  "status": "success",
  "message": "...",
  "data": { ... },
  "_links": {
    "self":   { "href": "/v1/users/abc123", "method": "GET" },
    "update": { "href": "/v1/users/abc123", "method": "PATCH" },
    "delete": { "href": "/v1/users/abc123", "method": "DELETE" }
  }
}
```

The `_links` object uses **relation names** as keys (HAL-style). Every response carries at minimum a `self` link.

### Setting a custom message

Use the `@ResponseMessage()` decorator:

```typescript
@Post()
@ResponseMessage('User created successfully')
async createUser(@Body() dto: CreateUserDto) {
  return this.usersService.create(dto);
}
```

### Adding HATEOAS links — `@HateoasLinks()`

Use the `@HateoasLinks()` decorator with a factory function. The factory receives the resolved data and the incoming `Request`, so hrefs can be built dynamically from IDs in the response payload.

```typescript
import { HateoasLinks } from '@common/decorators';

@Get(':id')
@ResponseMessage('User retrieved successfully')
@HateoasLinks<UserDocument>((data, req) => ({
  self:   { href: `${req.baseUrl}/${data.id}`, method: 'GET' },
  update: { href: `${req.baseUrl}/${data.id}`, method: 'PATCH' },
  delete: { href: `${req.baseUrl}/${data.id}`, method: 'DELETE' },
  cards:  { href: `${req.baseUrl}/${data.id}/cards`, method: 'GET' },
}))
async getUser(@Param('id') id: string) {
  return this.usersService.getUser(id);
}
```

**Rules**:
- Factory-provided links are merged on top of any auto-generated links, so they can override defaults.
- Links are optional per-method — add them wherever the client needs navigation context.
- Bare endpoints with no decorator get a `self` link auto-generated from the current URL.

### Paginated responses

For paginated endpoints, the interceptor **automatically generates** `first`, `prev`, `self`, `next`, and `last` links from the `mongoose-paginate-v2` payload. No decorator needed.

```json
{
  "status": "success",
  "message": "Users retrieved successfully",
  "data": {
    "docs": [...],
    "totalDocs": 264,
    "limit": 10,
    "page": 2,
    "totalPages": 27,
    "pagingCounter": 11,
    "hasPrevPage": true,
    "hasNextPage": true,
    "prevPage": 1,
    "nextPage": 3
  },
  "_links": {
    "first": { "href": "/v1/users?limit=10&page=1", "method": "GET" },
    "prev":  { "href": "/v1/users?limit=10&page=1", "method": "GET" },
    "self":  { "href": "/v1/users?limit=10&page=2", "method": "GET" },
    "next":  { "href": "/v1/users?limit=10&page=3", "method": "GET" },
    "last":  { "href": "/v1/users?limit=10&page=27", "method": "GET" }
  }
}
```

You can still add a `@HateoasLinks()` decorator to a paginated endpoint to append extra links (e.g. a `create` link on the collection):

```typescript
@Get()
@ResponseMessage('Users retrieved successfully')
@HateoasLinks((_, req) => ({
  create: { href: req.baseUrl, method: 'POST', title: 'Create a new user' },
}))
async getUsers(@Query() pagination: PaginationDto) {
  return this.usersService.getUsers(pagination);
}
```

### HateoasLink type reference

```typescript
interface HateoasLink {
  href: string;                                              // Target URI (absolute or path-only)
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';   // HTTP method for the action
  title?: string;                                            // Human-readable label (optional)
}
```

---

## Guards & Decorators

### Guards

| Guard | Purpose | Applied |
|-------|---------|---------|
| `JwtGuard` | Validates JWT & attaches user to request | Per-controller or globally |
| `RolesGuard` | Checks `@Roles()` metadata against `user.roles` | Per-controller |

### Custom decorators

| Decorator | Usage | Purpose |
|-----------|-------|---------|
| `@CurrentUser()` | `@CurrentUser() user: UserDocument` | Extract authenticated user from request |
| `@Public()` | Class or method | Skip JWT authentication |
| `@Roles(UserRole.ADMIN)` | Class or method | Require specific role(s) |
| `@RequirePermissions(Permission.VIEW_CARD)` | Method | Require specific permission(s) |
| `@ResponseMessage('...')` | Method | Set custom success message for response wrapper |
| `@HateoasLinks<T>(factory)` | Method | Attach HATEOAS `_links` via a `(data, req) => HateoasLinksMap` factory |

---

## External Provider Services

**File location**: `src/common/http/<provider>/`

```
src/common/http/
├── safehaven/
│   ├── safehaven.service.ts      # SafeHaven API client
│   └── safehaven.module.ts
├── sudo/
│   └── sudo.service.ts           # Sudo Africa API client
└── maplerad/
    └── maplerad.service.ts       # Maplerad API client
```

**Conventions**:

- Each provider client is an `@Injectable()` service.
- All HTTP calls use NestJS `HttpService` (from `@nestjs/axios`).
- Provider services **never** throw raw HTTP errors — wrap them in `ProviderException`.
- Store API keys and secrets in environment variables, access via `ConfigService`.

---

## Bootstrap (`main.ts`)

```typescript
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app/app.module';
import { AppExceptionFilter } from './common/exceptions/app.exception-filter';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Global validation pipe
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }));

  // Global exception filter
  app.useGlobalFilters(new AppExceptionFilter(app.get(ConfigService)));

  // Global response interceptor
  app.useGlobalInterceptors(new ResponseInterceptor());

  // Swagger
  // ... setup

  await app.listen(process.env.PORT || 3000);
}
bootstrap();
```

---

## Quick Checklist for New Features

When implementing a new feature module:

1. **Schema**
   - Define Mongoose schema in `src/app/<feature>/schemas/<feature>.schema.ts`.
   - Attach `mongoose-paginate-v2` plugin if listing endpoints exist.

2. **DTOs**
   - Create request DTOs in `src/app/<feature>/dtos/`.
   - Apply `class-validator` decorators and `@ApiProperty`.

3. **Service**
   - Create `@Injectable()` service in `src/app/<feature>/services/<feature>.service.ts`.
   - All business logic lives here.
   - Throw NestJS exceptions or `BaseException` subclasses for errors.
   - Use `.paginate()` for paginated queries — return its result directly.

4. **Controller**
   - Create controller in `src/app/<feature>/controllers/<feature>.controller.ts`.
   - Decorate with `@ApiTags`, `@Controller`, `@UseGuards`.
   - Extract params via `@Body()`, `@Param()`, `@Query()`, `@CurrentUser()`.
   - Call service and return result — **no response formatting**.
   - Add `@HateoasLinks()` on resource endpoints to expose navigation links.
   - Paginated endpoints get `first/prev/self/next/last` links automatically — no decorator needed unless adding extra relations.

5. **Module**
   - Create module in `src/app/<feature>/<feature>.module.ts`.
   - Register schema, controller, service.
   - Import into `AppModule`.

6. **Errors**
   - Rely on `AppExceptionFilter` for all error translation.
   - Use `ErrorCodes` enum for domain-specific error categorization.

7. **Documentation**
   - Every new endpoint must be documented in [ENDPOINTS.md](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-server/ENDPOINTS.md).
   - Ensure the structure remains easy to follow and includes sample requests/responses.

---

This file is safe to copy to other NestJS projects or hand to any AI agent as the canonical description of how backend code should be structured in this repository.
