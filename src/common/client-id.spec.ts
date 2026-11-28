import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createWithClientId, nullIfNotFound } from './client-id';

const ID = '3f2b8c1e-6a4d-4e7b-9c1a-2d5e8f0a1b3c';

function uniqueViolation() {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
  });
}

describe('createWithClientId', () => {
  it('inserts directly when no client id is sent', async () => {
    const lookup = { owned: jest.fn(), exists: jest.fn() };
    const insert = jest.fn().mockResolvedValue({ id: 'server-id' });

    await expect(
      createWithClientId(undefined, lookup, insert),
    ).resolves.toEqual({
      id: 'server-id',
    });
    expect(lookup.owned).not.toHaveBeenCalled();
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it('inserts when the client id is new', async () => {
    const lookup = {
      owned: jest.fn().mockResolvedValue(null),
      exists: jest.fn().mockResolvedValue(false),
    };
    const insert = jest.fn().mockResolvedValue({ id: ID, created: true });

    await expect(createWithClientId(ID, lookup, insert)).resolves.toEqual({
      id: ID,
      created: true,
    });
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it('returns the existing record on a retry instead of inserting again', async () => {
    const lookup = {
      owned: jest.fn().mockResolvedValue({ id: ID, existing: true }),
      exists: jest.fn(),
    };
    const insert = jest.fn();

    await expect(createWithClientId(ID, lookup, insert)).resolves.toEqual({
      id: ID,
      existing: true,
    });
    expect(insert).not.toHaveBeenCalled();
  });

  it("rejects an id that belongs to another user's record", async () => {
    const lookup = {
      owned: jest.fn().mockResolvedValue(null),
      exists: jest.fn().mockResolvedValue(true),
    };
    const insert = jest.fn();

    await expect(createWithClientId(ID, lookup, insert)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(insert).not.toHaveBeenCalled();
  });

  it('returns the winner when two copies of the same create race', async () => {
    const lookup = {
      owned: jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: ID, existing: true }),
      exists: jest.fn().mockResolvedValue(false),
    };
    const insert = jest.fn().mockRejectedValue(uniqueViolation());

    await expect(createWithClientId(ID, lookup, insert)).resolves.toEqual({
      id: ID,
      existing: true,
    });
  });

  it('re-throws unique violations on other fields (for example a duplicate name)', async () => {
    const error = uniqueViolation();
    const lookup = {
      owned: jest.fn().mockResolvedValue(null),
      exists: jest.fn().mockResolvedValue(false),
    };
    const insert = jest.fn().mockRejectedValue(error);

    await expect(createWithClientId(ID, lookup, insert)).rejects.toBe(error);
  });

  it('re-throws business-rule errors from the insert unchanged', async () => {
    const error = new Error('Amount must be greater than zero');
    const lookup = {
      owned: jest.fn().mockResolvedValue(null),
      exists: jest.fn().mockResolvedValue(false),
    };

    await expect(
      createWithClientId(ID, lookup, jest.fn().mockRejectedValue(error)),
    ).rejects.toBe(error);
  });
});

describe('nullIfNotFound', () => {
  it('maps NotFoundException to null and keeps other errors', async () => {
    await expect(
      nullIfNotFound(Promise.reject(new NotFoundException())),
    ).resolves.toBeNull();
    const other = new Error('boom');
    await expect(nullIfNotFound(Promise.reject(other))).rejects.toBe(other);
  });
});
