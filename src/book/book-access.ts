import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/** The Prisma service or a transaction client. */
type BookReader = Pick<Prisma.TransactionClient, 'book' | '$queryRaw'>;

/**
 * Throws 404 unless the book exists and belongs to the user. Another user's
 * book is reported as not found, so its existence isn't revealed.
 *
 * With `lock` (inside a transaction), first takes the book's
 * `FOR NO KEY UPDATE` row lock so concurrent cash movements on it serialize.
 */
export async function assertOwnsBook(
  db: BookReader,
  userId: string,
  bookId: string,
  { lock = false }: { lock?: boolean } = {},
): Promise<void> {
  if (lock) {
    await db.$queryRaw(
      Prisma.sql`SELECT "id" FROM "Book" WHERE "id" = ${bookId} AND "userId" = ${userId} FOR NO KEY UPDATE`,
    );
  }
  const book = await db.book.findFirst({
    where: { id: bookId, userId },
    select: { id: true },
  });
  if (!book) throw new NotFoundException(`Book ${bookId} not found`);
}
