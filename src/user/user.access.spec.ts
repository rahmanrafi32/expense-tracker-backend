import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';

import type { AuthenticatedRequest } from '../common';
import { PrismaService } from '../database/prisma.service';
import { UpdateUserDto } from './dto/update-user.dto';
import { UserController } from './user.controller';
import { UserService } from './user.service';

const requestFor = (userId: string) =>
  ({ user: { userId } }) as AuthenticatedRequest;

describe('UserController access', () => {
  const userService = {
    findOne: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
  };
  const controller = new UserController(userService as unknown as UserService);

  beforeEach(() => jest.clearAllMocks());

  it('has no route that lists every user', () => {
    expect(
      (controller as unknown as Record<string, unknown>).findAll,
    ).toBeUndefined();
  });

  it('reads, updates, and deletes only the user in the token', () => {
    void controller.findMe(requestFor('me'));
    void controller.updateMe(requestFor('me'), { firstName: 'X' });
    void controller.removeMe(requestFor('me'));

    expect(userService.findOne).toHaveBeenCalledWith('me');
    expect(userService.update).toHaveBeenCalledWith('me', { firstName: 'X' });
    expect(userService.remove).toHaveBeenCalledWith('me');
  });
});

describe('UpdateUserDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const metadata: ArgumentMetadata = { type: 'body', metatype: UpdateUserDto };

  it.each([[{ password: 'N3w!pass' }], [{ email: 'attacker@example.com' }]])(
    'rejects %p',
    async (body) => {
      await expect(pipe.transform(body, metadata)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    },
  );

  it('accepts profile fields', async () => {
    await expect(
      pipe.transform({ firstName: 'Jane', country: 'Bangladesh' }, metadata),
    ).resolves.toEqual({ firstName: 'Jane', country: 'Bangladesh' });
  });
});

describe('UserService never returns the password hash', () => {
  const user = {
    findUnique: jest.fn().mockResolvedValue({ profilePic: null }),
    update: jest.fn().mockResolvedValue({ id: 'me' }),
    delete: jest.fn().mockResolvedValue({ id: 'me' }),
  };
  const service = new UserService({ user } as unknown as PrismaService, {
    deleteImage: jest.fn(),
  });

  it('omits the password on read, update, and delete', async () => {
    await service.findOne('me');
    await service.update('me', { firstName: 'Jane' });
    await service.remove('me');

    const omitsPassword = expect.objectContaining({
      omit: { password: true },
    }) as unknown;
    expect(user.findUnique).toHaveBeenNthCalledWith(1, omitsPassword);
    expect(user.update).toHaveBeenCalledWith(omitsPassword);
    expect(user.delete).toHaveBeenCalledWith(omitsPassword);
  });
});
