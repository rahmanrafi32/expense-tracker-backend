import { Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';

import { PrismaService } from '../database/prisma.service';
import { EmailNotificationService } from '../email-notification/email-notification.service';
import { AuthService } from './auth.service';

jest.mock('bcrypt', () => {
  const actual = jest.requireActual<typeof import('bcrypt')>('bcrypt');
  return {
    ...actual,
    compare: jest.fn((data: string, encrypted: string): Promise<boolean> =>
      actual.compare(data, encrypted),
    ),
  };
});

const newUser = {
  firstName: 'Jane',
  lastName: 'Doe',
  email: 'jane@example.com',
  password: 'P@ssw0rd!',
};

const makeService = (user: Record<string, jest.Mock>) =>
  new AuthService(
    { user } as unknown as PrismaService,
    {} as JwtService,
    {} as EmailNotificationService,
    new ConfigService(),
  );

describe('AuthService does not reveal which emails have accounts', () => {
  beforeEach(() => jest.clearAllMocks());

  it('gives a taken email the same signup reply as a new one', async () => {
    const created = await makeService({
      create: jest.fn().mockResolvedValue({ id: 'u1' }),
    }).signup(newUser);

    const taken = await makeService({
      create: jest.fn().mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      ),
    }).signup(newUser);

    expect(taken).toEqual(created);
    expect(created).toEqual(
      expect.objectContaining({ success: true, statusCode: 201 }),
    );
    expect(created.data).toBeUndefined();
  });

  it('runs bcrypt for an unknown email', async () => {
    const service = makeService({
      findUnique: jest.fn().mockResolvedValue(null),
    });

    await expect(
      service.validateUser('nobody@example.com', 'P@ssw0rd!'),
    ).resolves.toBeNull();
    expect(bcrypt.compare).toHaveBeenCalledTimes(1);
  });

  it('still logs in with the right password', async () => {
    const password = await bcrypt.hash('P@ssw0rd!', 4);
    const service = makeService({
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'u1', email: newUser.email, password }),
    });

    await expect(
      service.validateUser(newUser.email, 'P@ssw0rd!'),
    ).resolves.toEqual({ id: 'u1', email: newUser.email });
    await expect(
      service.validateUser(newUser.email, 'wrong!'),
    ).resolves.toBeNull();
  });
});
