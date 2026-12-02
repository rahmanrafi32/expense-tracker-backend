import { InternalServerErrorException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { feesCategoryId } from './fees-category';

function db(found: { id: string } | null) {
  const findFirst = jest.fn().mockResolvedValue(found);
  return {
    findFirst,
    client: { category: { findFirst } } as unknown as Prisma.TransactionClient,
  };
}

describe('feesCategoryId', () => {
  it('finds the built-in expense category by name', async () => {
    const { client, findFirst } = db({ id: 'fees' });
    await expect(feesCategoryId(client)).resolves.toBe('fees');
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { name: 'Fees & charges', userId: null, isIncome: false },
      }),
    );
  });

  it('fails clearly when the migration has not run', async () => {
    await expect(feesCategoryId(db(null).client)).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });
});
