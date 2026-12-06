import { type INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { BalanceService } from './balance/balance.service';
import { BookService } from './book/book.service';
import { PrismaService } from './database/prisma.service';
import { TransactionService } from './transaction/transaction.service';
import { WalletService } from './wallet/wallet.service';

/**
 * Boots the real module graph (no database: Prisma is stubbed), so a provider
 * that a module can't resolve, or a route that loses its guard, fails here.
 */
describe('AppModule', () => {
  let app: INestApplication<App> & NestExpressApplication;
  const prisma = { book: { findMany: jest.fn().mockResolvedValue([]) } };

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    process.env.JWT_SECRET ??= 'test-jwt-secret';
    process.env.CRON_SECRET ??= 'test-cron-secret';
    process.env.RESEND_API_KEY ??= 're_test';

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app, app.get(ConfigService));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  it('shares one BalanceService instance across modules', () => {
    const balance = app.get(BalanceService);
    // The consumers keep it in a private field.
    const injected = [
      Reflect.get(app.get(BookService), 'balance'),
      Reflect.get(app.get(WalletService), 'balance'),
      Reflect.get(app.get(TransactionService), 'balanceService'),
    ];
    for (const instance of injected) expect(instance).toBe(balance);
  });

  it('keeps public routes open', async () => {
    await request(app.getHttpServer()).get('/health').expect(200);
  });

  it('requires a session everywhere else', async () => {
    await request(app.getHttpServer()).get('/books').expect(401);
    await request(app.getHttpServer()).get('/auth/me').expect(401);
  });

  it('identifies the user from the access_token cookie', async () => {
    const token = app.get(JwtService).sign({ sub: 'user-1' });
    await request(app.getHttpServer())
      .get('/books')
      .set('Cookie', `access_token=${token}`)
      .expect(200);
    expect(prisma.book.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-1' } }),
    );
  });

  it('validates bodies globally', async () => {
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'not-an-email', unexpected: true })
      .expect(400);
  });

  it('protects cron with its own secret, not a user session', async () => {
    await request(app.getHttpServer()).get('/cron/daily').expect(401);
  });

  it('rate-limits password-reset requests per client behind the proxy', async () => {
    const forgot = (ip: string) =>
      request(app.getHttpServer())
        .post('/auth/forgot-password')
        .set('X-Forwarded-For', ip)
        .send({});

    await forgot('203.0.113.1').expect(400);
    await forgot('203.0.113.1').expect(400);
    await forgot('203.0.113.1').expect(429);
    // Another user behind the same proxy has their own allowance.
    await forgot('203.0.113.2').expect(400);
  });
});
