import type { Request, Response } from 'express';

export interface PaginationParams {
  page: number;
  limit: number;
  skip: number;
}

/**
 * Parses optional ?page and ?limit query parameters for backward-compatible pagination.
 * Returns null when neither parameter is supplied so unpaginated callers receive full data
 * without silent truncation.
 */
export function parseOptionalPagination(req: Request): PaginationParams | null {
  const rawPage = req.query.page;
  const rawLimit = req.query.limit;
  if (rawPage === undefined && rawLimit === undefined) {
    return null;
  }

  const parsedPage = Number(rawPage ?? 1);
  const parsedLimit = Number(rawLimit ?? 50);

  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? Math.trunc(parsedPage) : 1;
  const limit = Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.min(Math.trunc(parsedLimit), 500) : 50;

  return {
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

/**
 * Applies standard pagination headers while preserving array JSON responses for existing clients.
 */
export function applyPaginationHeaders<T>(res: Response, items: T[], params: PaginationParams | null): T[] {
  if (!params) {
    return items;
  }
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / params.limit));
  res.setHeader('X-Total-Count', String(total));
  res.setHeader('X-Page', String(params.page));
  res.setHeader('X-Limit', String(params.limit));
  res.setHeader('X-Total-Pages', String(totalPages));
  return items.slice(params.skip, params.skip + params.limit);
}
