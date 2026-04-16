import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';

// ─── Metadata keys ────────────────────────────────────────────────────────────

export const RESPONSE_MESSAGE_KEY = 'response_message';
export const HATEOAS_LINKS_KEY = 'hateoas_links';

// ─── Decorators ───────────────────────────────────────────────────────────────

/**
 * Set a custom success message on a controller method.
 *
 * @example
 *   @Post()
 *   @ResponseMessage('User created successfully')
 *   async create(@Body() dto: CreateUserDto) { ... }
 */
export const ResponseMessage = (message: string) =>
  Reflect.metadata(RESPONSE_MESSAGE_KEY, message);

/**
 * Attach HATEOAS _links to the response via a factory function.
 * The factory receives the resolved data and the incoming Request,
 * so hrefs can be built dynamically from IDs in the response payload.
 *
 * Auto-generated pagination links (first/prev/self/next/last) are
 * merged BEFORE the factory runs, so the factory can override them.
 *
 * @example
 *   @Get(':id')
 *   @HateoasLinks<UserDocument>((data, req) => ({
 *     self:   { href: `${req.baseUrl}/${data.id}`, method: 'GET' },
 *     update: { href: `${req.baseUrl}/${data.id}`, method: 'PATCH' },
 *     delete: { href: `${req.baseUrl}/${data.id}`, method: 'DELETE' },
 *   }))
 *   async getUser(@Param('id') id: string) { ... }
 */
export const HateoasLinks = <T = unknown>(factory: HateoasLinksFactory<T>) =>
  Reflect.metadata(HATEOAS_LINKS_KEY, factory);

// ─── Types ────────────────────────────────────────────────────────────────────

/** A single hypermedia link. */
export interface HateoasLink {
  /** The target URI. */
  href: string;
  /** HTTP method to use when following the link. */
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Human-readable label (optional). */
  title?: string;
}

/** Map of relation name → link (HAL-style). */
export interface HateoasLinksMap {
  [rel: string]: HateoasLink;
}

/** Factory signature passed to @HateoasLinks(). */
export type HateoasLinksFactory<T = unknown> = (
  data: T,
  req: Request,
) => HateoasLinksMap;

/** Standard response envelope (successful paths). */
export interface ApiResponse<T = unknown> {
  status: 'success';
  message: string;
  data: T;
  /** HATEOAS hypermedia links. Always present — minimum: { self }. */
  _links: HateoasLinksMap;
}

// ─── Pagination helpers ───────────────────────────────────────────────────────

interface PaginatedPayload {
  docs: unknown[];
  page: number;
  totalPages: number;
  limit: number;
  hasPrevPage: boolean;
  hasNextPage: boolean;
  prevPage: number | null;
  nextPage: number | null;
}

function isPaginated(data: unknown): data is PaginatedPayload {
  return (
    typeof data === 'object' &&
    data !== null &&
    'docs' in data &&
    'page' in data &&
    'totalPages' in data
  );
}

/**
 * Build first / prev / self / next / last links for a paginated payload.
 * Preserves all existing query-string params except `page`.
 */
function buildPaginationLinks(
  data: PaginatedPayload,
  req: Request,
): HateoasLinksMap {
  const base = `${req.protocol}://${req.get('host')}${req.path}`;

  const buildHref = (page: number): string => {
    const params = new URLSearchParams({
      ...Object.fromEntries(
        Object.entries(req.query as Record<string, string>).filter(
          ([k]) => k !== 'page',
        ),
      ),
      limit: String(data.limit),
      page: String(page),
    });
    return `${base}?${params.toString()}`;
  };

  const links: HateoasLinksMap = {
    self: { href: buildHref(data.page), method: 'GET' },
    first: { href: buildHref(1), method: 'GET' },
    last: { href: buildHref(data.totalPages), method: 'GET' },
  };

  if (data.hasPrevPage && data.prevPage !== null) {
    links.prev = { href: buildHref(data.prevPage), method: 'GET' };
  }
  if (data.hasNextPage && data.nextPage !== null) {
    links.next = { href: buildHref(data.nextPage), method: 'GET' };
  }

  return links;
}

// ─── Interceptor ──────────────────────────────────────────────────────────────

/**
 * Global interceptor that wraps all successful controller returns into:
 *   { status, message, data, _links }
 *
 * _links behaviour:
 *   1. Paginated responses → first/prev/self/next/last generated automatically.
 *   2. @HateoasLinks() decorator → factory result merged on top.
 *   3. Bare (non-paginated, no decorator) → { self } pointing at current URL.
 *
 * Register in main.ts:
 *   app.useGlobalInterceptors(new ResponseInterceptor(app.get(Reflector)));
 */
@Injectable()
export class ResponseInterceptor<T>
  implements NestInterceptor<T, ApiResponse<T>>
{
  constructor(private readonly reflector: Reflector) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<ApiResponse<T>> {
    const message: string =
      this.reflector.get<string>(RESPONSE_MESSAGE_KEY, context.getHandler()) ??
      'Request successful';

    const linksFactory = this.reflector.get<HateoasLinksFactory<T> | undefined>(
      HATEOAS_LINKS_KEY,
      context.getHandler(),
    );

    const req = context.switchToHttp().getRequest<Request>();

    return next.handle().pipe(
      map((data: T) => {
        // 1. Start with pagination links (if applicable)
        let links: HateoasLinksMap = isPaginated(data)
          ? buildPaginationLinks(data as unknown as PaginatedPayload, req)
          : {
              self: {
                href: `${req.protocol}://${req.get('host')}${req.originalUrl}`,
                method: req.method as HateoasLink['method'],
              },
            };

        // 2. Merge decorator-provided links on top (allows overrides)
        if (linksFactory) {
          links = { ...links, ...linksFactory(data, req) };
        }

        return {
          status: 'success' as const,
          message,
          data,
          _links: links,
        };
      }),
    );
  }
}
