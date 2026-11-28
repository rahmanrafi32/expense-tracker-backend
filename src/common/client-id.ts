import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * Idempotent creates for offline-first clients.
 *
 * The mobile app generates a record's UUID itself and may send the same create more than once
 * (a retry after a lost response, or a queued change replayed after reconnecting). When the id
 * already belongs to this user, the existing record is returned instead of creating a duplicate;
 * the original create's side effects (balances, allocations) are not applied twice because a
 * duplicate insert fails inside the same database transaction and rolls it back.
 */
export type ClientIdLookup<T> = {
  /** The record with this id if it belongs to the current user, otherwise null. */
  owned: (id: string) => Promise<T | null>;
  /** Whether any record (of any user) already uses this id. */
  exists: (id: string) => Promise<boolean>;
};

function isUniqueViolation(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

async function findExisting<T>(
  id: string,
  lookup: ClientIdLookup<T>,
): Promise<T | null> {
  const owned = await lookup.owned(id);
  if (owned) return owned;
  if (await lookup.exists(id)) {
    throw new ConflictException('This id is already used by another record.');
  }
  return null;
}

export async function createWithClientId<T, R>(
  id: string | undefined,
  lookup: ClientIdLookup<T>,
  insert: () => Promise<R>,
): Promise<T | R> {
  if (!id) return insert();

  const existing = await findExisting(id, lookup);
  if (existing) return existing;

  try {
    return await insert();
  } catch (error) {
    // Two copies of the same create raced: the loser hits the primary key. Any other unique
    // violation (for example a duplicate category name) is re-thrown unchanged.
    if (isUniqueViolation(error)) {
      const raced = await findExisting(id, lookup);
      if (raced) return raced;
    }
    throw error;
  }
}

/** Turns a service's `findOne` NotFoundException into null for `ClientIdLookup.owned`. */
export function nullIfNotFound<T>(promise: Promise<T>): Promise<T | null> {
  return promise.catch((error: unknown) => {
    if (error instanceof NotFoundException) return null;
    throw error;
  });
}
