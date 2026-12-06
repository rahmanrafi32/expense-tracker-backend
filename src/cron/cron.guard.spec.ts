import { ExecutionContext, UnauthorizedException } from '@nestjs/common';

import { ConfigService } from '@nestjs/config';
import { CronGuard } from './cron.guard';

const contextWith = (authorization?: string) =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({ get: () => authorization }),
    }),
  }) as unknown as ExecutionContext;

describe('CronGuard', () => {
  const guard = new CronGuard(new ConfigService());
  const original = process.env.CRON_SECRET;

  beforeEach(() => {
    process.env.CRON_SECRET = 'cron-secret';
  });

  afterAll(() => {
    process.env.CRON_SECRET = original;
  });

  it('accepts the configured secret', () => {
    expect(guard.canActivate(contextWith('Bearer cron-secret'))).toBe(true);
  });

  it.each([
    [undefined],
    [''],
    ['Bearer wrong'],
    ['Bearer cron-secret-longer'],
    ['cron-secret'],
  ])('rejects %p', (authorization) => {
    expect(() => guard.canActivate(contextWith(authorization))).toThrow(
      UnauthorizedException,
    );
  });

  it('fails closed when no secret is configured', () => {
    delete process.env.CRON_SECRET;

    expect(() => guard.canActivate(contextWith('Bearer '))).toThrow(
      'CRON_SECRET is not configured',
    );
  });
});
