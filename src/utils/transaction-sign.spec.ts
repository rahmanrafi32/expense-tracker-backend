import { Prisma, TransactionType } from '@prisma/client';
import {
  MONEY_IN_TYPES,
  isMoneyIn,
  netOfTypeTotals,
  signedAmount,
  sumSigned,
  typeTotal,
  type TypeTotal,
} from './transaction-sign';

const decimal = (value: string) => new Prisma.Decimal(value);
const total = (type: TransactionType, amount: string | null): TypeTotal => ({
  type,
  _sum: { amount: amount === null ? null : decimal(amount) },
});

describe('transaction-sign', () => {
  describe('isMoneyIn', () => {
    it.each([
      [TransactionType.INCOME, true],
      [TransactionType.TRANSFER_IN, true],
      [TransactionType.OPENING_BALANCE, true],
      [TransactionType.EXPENSE, false],
      [TransactionType.TRANSFER_OUT, false],
    ])('%s → %s', (type, expected) => {
      expect(isMoneyIn(type)).toBe(expected);
    });

    it('covers every transaction type', () => {
      for (const type of Object.values(TransactionType)) {
        expect(() => isMoneyIn(type)).not.toThrow();
      }
    });
  });

  describe('MONEY_IN_TYPES', () => {
    it('lists exactly the types that add money', () => {
      expect([...MONEY_IN_TYPES].sort()).toEqual(
        [
          TransactionType.INCOME,
          TransactionType.OPENING_BALANCE,
          TransactionType.TRANSFER_IN,
        ].sort(),
      );
    });
  });

  describe('signedAmount', () => {
    it('keeps money in positive and negates money out, exactly', () => {
      expect(signedAmount(TransactionType.INCOME, '0.10').toFixed(2)).toBe(
        '0.10',
      );
      expect(
        signedAmount(TransactionType.TRANSFER_OUT, '200.05').toFixed(2),
      ).toBe('-200.05');
      expect(
        signedAmount(TransactionType.OPENING_BALANCE, decimal('99.99')).toFixed(
          2,
        ),
      ).toBe('99.99');
    });
  });

  describe('sumSigned', () => {
    it('nets every type without floating-point drift', () => {
      const net = sumSigned([
        { type: TransactionType.INCOME, amount: '0.10' },
        { type: TransactionType.INCOME, amount: '0.20' },
        { type: TransactionType.EXPENSE, amount: '0.30' },
        { type: TransactionType.OPENING_BALANCE, amount: '200.00' },
        { type: TransactionType.TRANSFER_OUT, amount: '50.00' },
        { type: TransactionType.TRANSFER_IN, amount: '25.00' },
      ]);

      expect(net.toFixed(2)).toBe('175.00');
    });

    it('is zero for no rows', () => {
      expect(sumSigned([]).isZero()).toBe(true);
    });

    it('treats a same-book transfer pair as no change', () => {
      const net = sumSigned([
        { type: TransactionType.TRANSFER_OUT, amount: '300.00' },
        { type: TransactionType.TRANSFER_IN, amount: '300.00' },
      ]);

      expect(net.isZero()).toBe(true);
    });
  });

  describe('typeTotal', () => {
    const totals = [
      total(TransactionType.INCOME, '1000.00'),
      total(TransactionType.EXPENSE, null),
    ];

    it('returns the summed amount of the type', () => {
      expect(typeTotal(totals, TransactionType.INCOME).toFixed(2)).toBe(
        '1000.00',
      );
    });

    it('returns 0 for a missing type or a null sum', () => {
      expect(typeTotal(totals, TransactionType.TRANSFER_IN).isZero()).toBe(
        true,
      );
      expect(typeTotal(totals, TransactionType.EXPENSE).isZero()).toBe(true);
    });
  });

  describe('netOfTypeTotals', () => {
    it('counts transfers and opening balances with their sign', () => {
      const net = netOfTypeTotals([
        total(TransactionType.INCOME, '1000.00'),
        total(TransactionType.EXPENSE, '400.00'),
        total(TransactionType.TRANSFER_OUT, '300.00'),
        total(TransactionType.TRANSFER_IN, null),
        total(TransactionType.OPENING_BALANCE, '200.00'),
      ]);

      expect(net.toFixed(2)).toBe('500.00');
    });
  });
});
