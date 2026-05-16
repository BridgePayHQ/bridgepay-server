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

import { SetMetadata } from '@nestjs/common';

// ─── Metadata keys ────────────────────────────────────────────────────────────

export const RESPONSE_MESSAGE_KEY = 'response_message';
export const HATEOAS_LINKS_KEY = 'hateoas_links';

// ─── Decorators ───────────────────────────────────────────────────────────────

/**
 * Set a custom success message on a controller method.
 */
export const ResponseMessage = (message: string) =>
  SetMetadata(RESPONSE_MESSAGE_KEY, message);

/**
 * Attach HATEOAS _links to the response via a factory function.
 */
export const HateoasLinks = <T = unknown>(factory: HateoasLinksFactory<T>) =>
  SetMetadata(HATEOAS_LINKS_KEY, factory);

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
        // Build links only if data is present and we want HATEOAS
        let links: HateoasLinksMap | undefined;
        
        if (data !== null && data !== undefined) {
          links = isPaginated(data)
            ? buildPaginationLinks(data as unknown as PaginatedPayload, req)
            : {
                self: {
                  href: `${req.protocol}://${req.get('host')}${req.originalUrl}`,
                  method: req.method as HateoasLink['method'],
                },
              };

          if (linksFactory) {
            links = { ...links, ...linksFactory(data, req) };
          }
        }

        // If data is an array, we cannot merge links into it without turning it into an object.
        // Instead, we'll keep data as an array and include links at the top level of the response.
        const isArray = Array.isArray(data);
        
        let finalData: any = data;
        let topLevelLinks: HateoasLinksMap | undefined;

        if (links && data !== null && data !== undefined) {
          if (isArray) {
            topLevelLinks = links;
          } else if (typeof data === 'object' && data !== null) {
            // If it's a Mongoose document, we MUST convert to a plain object
            // before spreading, otherwise we lose all schema-defined fields.
            const plainData =
              'toObject' in data &&
              typeof (data as { toObject: unknown }).toObject === 'function'
                ? (data as { toObject: () => Record<string, unknown> }).toObject()
                : data;

            finalData = { ...(plainData as Record<string, unknown>), _links: links };
          }
        }

        return {
          status: 'success',
          message,
          data: finalData as T,
          ...(topLevelLinks ? { _links: topLevelLinks } : {}),
        } as unknown as ApiResponse<T>;
      }),
    );
  }
}
