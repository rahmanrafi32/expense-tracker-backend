import { ForbiddenException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { csrfProtection } from './csrf.middleware';

const run = (method: string, headers: Record<string, string>) => {
  const request = {
    method,
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
  const next = jest.fn();
  csrfProtection(request, {} as Response, next);
  const [error] = next.mock.calls[0] as [unknown];
  return error;
};

describe('csrfProtection', () => {
  const allowed = 'https://expense.minhazurrahman.me';

  it.each([
    ['GET', { 'sec-fetch-site': 'cross-site' }],
    ['POST', { 'sec-fetch-site': 'same-origin' }],
    ['POST', { 'sec-fetch-site': 'same-site', origin: 'https://evil.test' }],
    ['POST', {}],
    ['PATCH', { origin: allowed }],
    ['DELETE', { 'sec-fetch-site': 'none', origin: allowed }],
  ])('lets %s with %p through', (method, headers) => {
    expect(run(method, headers)).toBeUndefined();
  });

  it.each([
    ['POST', { 'sec-fetch-site': 'cross-site', origin: allowed }],
    ['PUT', { origin: 'https://evil.test' }],
    ['DELETE', { 'sec-fetch-site': 'none', origin: 'https://evil.test' }],
  ])('refuses %s with %p', (method, headers) => {
    expect(run(method, headers)).toBeInstanceOf(ForbiddenException);
  });
});
