import { InternalServerErrorException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * The built-in expense category for transfer fees, inserted by the
 * `add_fees_and_charges_category` migration.
 */
export const FEES_CATEGORY_NAME = 'Fees & charges';

/** The id of the built-in "Fees & charges" category. Found by name, so a copy made by hand works. */
export async function feesCategoryId(
  db: Prisma.TransactionClient,
): Promise<string> {
  const category = await db.category.findFirst({
    where: { name: FEES_CATEGORY_NAME, userId: null, isIncome: false },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (!category)
    throw new InternalServerErrorException(
      `The built-in "${FEES_CATEGORY_NAME}" category is missing. Run the database migrations.`,
    );
  return category.id;
}
