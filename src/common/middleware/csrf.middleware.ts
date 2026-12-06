import { ForbiddenException } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/** Browser origins allowed to call the API with credentials (CORS and CSRF). */
export const ALLOWED_ORIGINS: ReadonlySet<string> = new Set([
  'https://salmon-forest-0428d1000.7.azurestaticapps.net',
  'https://expense.minhazurrahman.me',
  'http://localhost:4173',
  'http://localhost:5173',
]);

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Auth rides on cookies, so a state-changing request from another site is
 * refused: by Sec-Fetch-Site when the browser sends it, otherwise by Origin.
 * Requests with neither (non-browser clients) pass.
 */
export function csrfProtection(
  request: Request,
  _response: Response,
  next: NextFunction,
): void {
  if (!STATE_CHANGING_METHODS.has(request.method)) {
    next();
    return;
  }

  const fetchSite = request.get('sec-fetch-site');
  if (fetchSite === 'same-site' || fetchSite === 'same-origin') {
    next();
    return;
  }

  const origin = request.get('origin');
  if (fetchSite === 'cross-site' || (origin && !ALLOWED_ORIGINS.has(origin))) {
    next(new ForbiddenException('Request origin is not allowed'));
    return;
  }

  next();
}
