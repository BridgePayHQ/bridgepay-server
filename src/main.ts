import './instrument';
import { NestFactory, Reflector } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe, VersioningType, Logger } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import * as bodyParser from 'body-parser';
import { join } from 'path';
import { AppModule } from './app.module';
import { trustProxySetting } from '@common/utils/request.util';
import {
  DEFAULT_PRODUCTION_HOSTS,
  describeTarget,
  isProductionTarget,
} from './app/wallets/wallet-master-migration';
import { AppExceptionFilter } from './common/exceptions/app.exception-filter';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';
import { XssSanitizationPipe } from './common/pipes/xss.pipe';
import { winstonLogger } from './config/logger.config';
import * as dns from 'dns';
import { writeSync } from 'fs';

// On some Windows networks (IPv6 link-local DNS like fe80::1) Node's resolver
// falls back to 127.0.0.1, which breaks mongodb+srv:// SRV lookups with
// "querySrv ECONNREFUSED". If only loopback resolvers are visible, use public
// ones. Override with DNS_SERVERS=1.1.1.1,8.8.8.8 if needed.
const dnsOverride = process.env.DNS_SERVERS?.split(',').map((s) => s.trim());
const onlyLoopbackDns = dns
  .getServers()
  .every((s) => s.startsWith('127.') || s === '::1');
if (dnsOverride?.length || onlyLoopbackDns) {
  dns.setServers(dnsOverride?.length ? dnsOverride : ['1.1.1.1', '8.8.8.8']);
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: winstonLogger,
  });

  const configService = app.get(ConfigService);
  const mainLogger = new Logger('Bootstrap');

  // Never run a development or staging server (sandbox or mocked SafeHaven)
  // against the production database: its jobs and dashboard syncs would
  // write sandbox/mock answers onto real customers' wallets. Checked before
  // listening, so no request, webhook or scheduled job runs.
  const mongoUrl = configService.get<string>('MONGO_URL') ?? '';
  if (
    configService.get<string>('NODE_ENV') !== 'production' &&
    isProductionTarget(describeTarget(mongoUrl), DEFAULT_PRODUCTION_HOSTS)
  ) {
    mainLogger.error(
      `Refusing to start: NODE_ENV is "${configService.get<string>('NODE_ENV') ?? ''}" but MONGO_URL points at the production database (${describeTarget(mongoUrl).hosts.join(', ')}). Use the sandbox database for development.`,
    );
    await app.close();
    process.exit(1);
  }

  // Serve static assets from the public folder
  app.useStaticAssets(join(process.cwd(), 'public'), {
    prefix: '/public/',
  });

  // Only nginx on this machine may tell us the client's address; see
  // trustProxySetting. Rate limits (ThrottlerGuard) and audit logs read req.ip.
  const isProd = process.env.NODE_ENV === 'production';
  app.set('trust proxy', trustProxySetting());

  // Set global prefix
  app.setGlobalPrefix('api', {
    exclude: ['/', 'docs'],
  });

  // CORS configuration moved up
  const rawOrigins = process.env.CORS_ORIGIN || '';
  const allowedOrigins = rawOrigins
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (!isProd && allowedOrigins.length === 0) {
    mainLogger.warn('CORS_ORIGIN is not set — all cross-origin requests will be blocked in non-development mode');
  }

  if (process.env.NODE_ENV === 'development') {
    mainLogger.warn(
      'NODE_ENV=development — allowing all CORS origins for local testing',
    );
    app.enableCors({
      origin: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Requested-With',
        'Accept',
        'Origin',
        'X-Idempotency-Key',
      ],
      credentials: true,
      preflightContinue: false,
      optionsSuccessStatus: 204,
    });
  } else {
    app.enableCors({
      origin: (
        origin: string | undefined,
        callback: (err: Error | null, allow?: boolean) => void,
      ) => {
        if (!origin) { callback(null, true); return; }
        if (allowedOrigins.includes(origin)) {
          callback(null, true); return;
        }
        mainLogger.warn(`Blocked CORS origin: ${origin}`);
        callback(null, false);
      },
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Requested-With',
        'Accept',
        'Origin',
        'X-Idempotency-Key',
      ],
      credentials: true,
      preflightContinue: false,
      optionsSuccessStatus: 204,
    });
  }

  // File uploads use multipart/form-data (multer) and enforce their own per-route
  // limits. This JSON limit covers all non-file API bodies — 500 KB is generous
  // for any legitimate JSON payload in this API.
  app.use(bodyParser.json({ limit: '500kb' }));
  app.use(bodyParser.urlencoded({ limit: '500kb', extended: true }));

  // Middleware below CORS

  // Security & middleware
  app.use(
    helmet({
      hsts: {
        maxAge: 31_536_000,
        includeSubDomains: true,
        preload: true,
      },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: [],
        },
      },
      crossOriginEmbedderPolicy: true,
      crossOriginOpenerPolicy: { policy: 'same-origin' },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      permittedCrossDomainPolicies: { permittedPolicies: 'none' },
    }),
  );
  app.use(cookieParser());
  app.use(compression());

  // API versioning
  const defaultVersion = configService.get<string>('DEFAULT_API_VERSION') || '1';
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: defaultVersion.replace(/^v/, ''),
  });

  // Global pipes, filters, interceptors
  app.useGlobalPipes(
    new XssSanitizationPipe(),
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new AppExceptionFilter(configService));
  app.useGlobalInterceptors(new ResponseInterceptor(app.get(Reflector)));

  // Swagger
  const swaggerConfig = new DocumentBuilder()
    .setTitle('BridgePay')
    .setDescription(
      `
The API documentation for the BridgePay application.

## Authentication
All endpoints except those marked with \`@Public()\` require JWT Bearer authentication.

## Authorization
Endpoints are protected by roles and permissions:
- **SUPER_ADMIN**: Full system access
- **ADMIN**: Administrative access
- **ACCOUNT_OFFICER**: Limited admin access
- **CUSTOMER_SERVICE**: Finds customers and solves their problems; sees KYC status but cannot decide it
- **COMPLIANCE_LEAD**: Approves or rejects KYC and KYB, giving the reason and the next step
- **PAYMENT_ASSISTANT**: Payment processing access
- **USER**: Standard user access
    `.trim(),
    )
    .setVersion('1.0')
    .addTag('Public', 'Endpoints that do not require authentication')
    .addTag('Auth', 'Authentication endpoints')
    .addTag('Users', 'User management endpoints')
    .addTag('Wallets', 'Wallet endpoints')
    .addTag('Transactions', 'Transaction endpoints')
    .addTag('Cards', 'Card management endpoints')
    .addTag('KYC', 'Know Your Customer endpoints')
    .addTag('Payment Requests', 'Payment request endpoints')
    .addTag('Admin', 'Administrative endpoints')
    .addTag('System', 'System configuration and health endpoints')
    .addBearerAuth({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
      description: 'Enter your JWT token',
    })
    .build();

  // SwaggerModule.setup('docs', app, () =>
  //   SwaggerModule.createDocument(app, swaggerConfig),
  // );

  const port = process.env.PORT || 3300;
  await app.listen(port);

  // nginx (and most load balancers) keep idle upstream connections open for
  // 60s+. Node's default keepAliveTimeout is 5s, so nginx can reuse a socket
  // Node has already closed and answer the client with a spurious 502
  // ("upstream prematurely closed connection"). Outlive the proxy's idle
  // window; headersTimeout must stay strictly greater than keepAliveTimeout.
  const httpServer = app.getHttpServer();
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;

  mainLogger.log(`BridgePay server running on port ${port}`);
}

// Node 20 terminates the process on an unhandled rejection by default. Behind
// Docker's restart policy that turns one stray promise into a 502 for every
// in-flight request while the container comes back. Log it loudly instead;
// request-scoped failures are already answered by AppExceptionFilter.
process.on('unhandledRejection', (reason) => {
  const message = reason instanceof Error ? reason.stack ?? reason.message : String(reason);
  new Logger('Process').error(`Unhandled promise rejection: ${message}`);
});

// A synchronous throw outside any request means the process state is unknown;
// log it and exit so the container restarts cleanly rather than limping on.
process.on('uncaughtException', (error) => {
  const message = `Uncaught exception: ${error.stack ?? error.message}`;
  // Written synchronously first: the logger writes asynchronously and
  // process.exit() below ran before it flushed, so crashes left no trace in
  // the logs (Dec 2026: two silent restarts, a webhook lost to the 502).
  try {
    writeSync(2, `[BridgePay] FATAL ${new Date().toISOString()} ${message}\n`);
  } catch {
    // stderr unavailable: nothing more we can do
  }
  new Logger('Process').error(message);
  process.exit(1);
});

void bootstrap();
