# CLAUDE.md - BridgePay Server

## Build and Run Commands

- `bun dev` - Start development server with watch mode
- `bun run build` - Build the project
- `bun start` - Start the project
- `bun run prod` - Run build and start in production mode
- `bun run debug` - Start in debug mode
- `bun run lint` - Run ESLint
- `bun run format` - Run Prettier formatting

## Test Commands

- `bun test` - Run unit tests
- `bun run test:watch` - Run tests in watch mode
- `bun run test:e2e` - Run E2E tests
- `bun run test:cov` - Run tests with coverage

## Coding Standards (based on [NEST_CODING_STYLE.md](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-server/NEST_CODING_STYLE.md))

### Architecture

- **Framework**: NestJS 11 + Mongoose.
- **Modules**: Located in `src/app/<feature>/`. Use `MongooseModule.forFeature()` for schemas.
- **Controllers**: Thin controllers, only handle HTTP/Routing. Use `@ApiTags` and `@ApiOperation` for Swagger.
- **Services**: Business logic stays here. Inject models using `@InjectModel()`.
- **DTOs**: Use `class-validator` for request validation and `@ApiProperty` for Swagger.

### Patterns & conventions

- **Responses**: Return plain data. `ResponseInterceptor` handles standard wrapping.
- **HATEOAS**: Every response includes `_links`. Use `@HateoasLinks<T>((data, req) => ({...}))` on controller methods to define navigation links. Paginated endpoints automatically receive `first/prev/self/next/last` links — no decorator needed. Import from `@common/decorators`.
- **Errors**: Throw NestBuilt-in (`NotFoundException`, etc.) or `BaseException` for domain errors. Never use `res.status().json()`.
- **Async**: Use `async/await` for all operations.
- **Pagination**: Use `mongoose-paginate-v2`. Return paginate result directly to the interceptor.
- **Documentation**: All endpoints must be documented in `ENDPOINTS.md`. Update this file whenever a new endpoint is created.
- **Logging**: Use `private readonly logger = new Logger(ServiceName.name)`. Avoid `console.log`.
- **Guards**: Apply `JwtGuard` at class or method level. Use `@CurrentUser()` for auth context.
- **Naming**:
  - Classes: PascalCase (e.g., `UsersService`).
  - Methods/Properties: camelCase (e.g., `getProfile`).
  - Files: kebab-case (e.g., `users.controller.ts`).
  - DTOs suffix: `.dto.ts`.
  - Service suffix: `.service.ts`.
  - Schema suffix: `.schema.ts`.
