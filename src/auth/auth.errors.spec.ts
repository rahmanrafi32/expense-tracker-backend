import {
  ArgumentMetadata,
  BadRequestException,
  Logger,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

import { PrismaService } from '../database/prisma.service';
import { EmailNotificationService } from '../email-notification/email-notification.service';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';

describe('LoginDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const metadata: ArgumentMetadata = { type: 'body', metatype: LoginDto };

  it.each([
    [{ email: { contains: '@' }, password: 'x' }],
    [{ email: 'user@example.com', password: { length: 1 } }],
    [{ email: 'user@example.com' }],
    [{ email: 'not-an-email', password: 'x' }],
    [{ email: 'user@example.com', password: 'x', isAdmin: true }],
  ])('rejects %p', async (body) => {
    await expect(pipe.transform(body, metadata)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('accepts an email and password', async () => {
    await expect(
      pipe.transform({ email: 'user@example.com', password: 'x' }, metadata),
    ).resolves.toEqual({ email: 'user@example.com', password: 'x' });
  });
});

describe('AuthService error responses', () => {
  const failure = new Error('connect ECONNREFUSED 10.0.0.4:5432');
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockRejectedValue(failure),
    },
    refreshToken: {
      create: jest.fn().mockRejectedValue(failure),
      deleteMany: jest.fn().mockRejectedValue(failure),
    },
  };
  const service = new AuthService(
    prisma as unknown as PrismaService,
    { sign: jest.fn(() => 'token') } as unknown as JwtService,
    {} as EmailNotificationService,
    new ConfigService(),
  );

  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterAll(() => jest.restoreAllMocks());

  it.each([
    [
      'login',
      () => service.login({ id: 'u1' } as Parameters<AuthService['login']>[0]),
      'Failed to login',
    ],
    [
      'signup',
      () =>
        service.signup({
          firstName: 'A',
          lastName: 'B',
          email: 'a@example.com',
          password: 'P@ssw0rd!',
        }),
      'Failed to register user',
    ],
    [
      'revoke',
      () => service.revokeRefreshToken('t'),
      'Failed to revoke refresh token',
    ],
    [
      'revoke all',
      () => service.revokeAllRefreshTokens('u1'),
      'Failed to revoke refresh tokens',
    ],
  ])(
    '%s returns a generic message without the error or stack',
    async (_name, call, message) => {
      const response = await call();

      expect(response).toEqual(
        expect.objectContaining({ success: false, message }),
      );
      expect(response.data).toBeUndefined();
      expect(JSON.stringify(response)).not.toContain('ECONNREFUSED');
    },
  );
});
