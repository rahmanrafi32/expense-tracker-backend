import { BadRequestException } from '@nestjs/common';
import { Dps, DpsInstallment, DpsStatus, Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AllocationService } from '../allocation/allocation.service';
import { BalanceService } from '../balance/balance.service';
import { PrismaService } from '../database/prisma.service';
import { CreateDpsDto, DpsInstallmentDto } from './dto/dps.dto';
import { DpsService } from './dps.service';

type DpsRecord = Dps & { installments: DpsInstallment[] };
const decimal = (value: string) => new Prisma.Decimal(value);
const original: DpsRecord = {
  id: 'dps',
  bookId: 'book',
  bankName: 'City Bank',
  accountLabel: null,
  installmentAmount: decimal('5000.00'),
  tenureMonths: 2,
  startDate: new Date('2026-10-10'),
  interestRate: null,
  maturityAmount: null,
  status: DpsStatus.ACTIVE,
  closedDate: null,
  payoutAmount: null,
  notes: null,
  createdAt: new Date('2026-10-01'),
  updatedAt: new Date('2026-10-01'),
  installments: [],
};
const installment = (n: number): DpsInstallment => ({
  id: `i${n}`,
  dpsId: 'dps',
  installmentNo: n,
  amount: decimal('5000.00'),
  fineAmount: null,
  date: new Date('2026-10-10'),
  notes: null,
  transactionId: `t${n}`,
  createdAt: new Date('2026-10-10'),
});
const payment: DpsInstallmentDto = {
  amount: '5000.00',
  date: '2026-11-16',
  paymentMethodId: 'method',
};

/** The `data` of a Prisma call mock's first call, typed for assertions. */
function firstData(mock: jest.Mock) {
  const [[args]] = mock.mock.calls as unknown as [[{ data: object }]];
  return args.data;
}

function setup(dps: DpsRecord = original) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    book: { findFirst: jest.fn().mockResolvedValue({ id: 'book' }) },
    dps: {
      findFirst: jest.fn().mockImplementation(() => Promise.resolve(dps)),
      create: jest.fn().mockResolvedValue(dps),
      update: jest.fn().mockResolvedValue(dps),
      delete: jest.fn().mockResolvedValue(dps),
    },
    dpsInstallment: {
      create: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
    paymentMethod: { findFirst: jest.fn().mockResolvedValue({ id: 'method' }) },
    bookWallet: { findFirst: jest.fn().mockResolvedValue(null) },
    transaction: {
      create: jest.fn().mockResolvedValue({ id: 'transaction' }),
      findMany: jest.fn().mockResolvedValue([{ id: 'payout' }]),
      delete: jest.fn().mockResolvedValue({}),
    },
    allocationConsumption: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ batchId: 'batch', amount: decimal('5000.00') }]),
    },
    allocationBatch: { update: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn(
      (callback: (client: Prisma.TransactionClient) => Promise<unknown>) =>
        callback(tx as unknown as Prisma.TransactionClient),
    ),
  };
  const balance = { updateBookBalance: jest.fn().mockResolvedValue(undefined) };
  const allocation = {
    consumeUnallocated: jest.fn().mockResolvedValue(undefined),
  };
  const service = new DpsService(
    prisma as unknown as PrismaService,
    balance as unknown as BalanceService,
    allocation as unknown as AllocationService,
  );
  return { tx, balance, allocation, service };
}

describe('DpsService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-16T06:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('posts the next installment plus fine as a DPS expense', async () => {
    const { service, tx, allocation, balance } = setup({
      ...original,
      installments: [installment(1)],
    });
    await service.payInstallment('user', 'dps', {
      ...payment,
      fineAmount: '50.00',
      notes: 'Paid at branch',
    });
    const [[posted]] = tx.transaction.create.mock.calls as unknown as [
      [
        {
          data: {
            type: string;
            dpsId: string;
            amount: Prisma.Decimal;
            remark: string;
            date: Date;
          };
        },
      ],
    ];
    expect(posted.data).toMatchObject({
      type: 'EXPENSE',
      dpsId: 'dps',
      remark: 'DPS installment 2/2 · City Bank · Paid at branch',
    });
    // Paid today: posted at the current time, so it lists first among today's transactions.
    expect(posted.data.date.toISOString()).toBe('2026-11-16T06:00:00.000Z');
    expect(posted.data.amount.toFixed(2)).toBe('5050.00');
    expect(allocation.consumeUnallocated).toHaveBeenCalled();
    expect(firstData(tx.dpsInstallment.create)).toMatchObject({
      installmentNo: 2,
      transactionId: 'transaction',
    });
    expect(balance.updateBookBalance).toHaveBeenCalledWith(tx, 'book');
    expect(tx.$queryRaw).toHaveBeenCalled();
  });

  it('rejects installments beyond the tenure, on closed accounts, or future dated', async () => {
    await expect(
      setup({
        ...original,
        installments: [installment(1), installment(2)],
      }).service.payInstallment('user', 'dps', payment),
    ).rejects.toThrow(BadRequestException);
    await expect(
      setup({ ...original, status: DpsStatus.ENCASHED }).service.payInstallment(
        'user',
        'dps',
        payment,
      ),
    ).rejects.toThrow('closed');
    await expect(
      setup().service.payInstallment('user', 'dps', {
        ...payment,
        date: '2026-11-17',
      }),
    ).rejects.toThrow('future');
  });

  it('posts installments and payouts at the device’s postedAt', async () => {
    const postedAt = '2026-11-16T05:30:00.000Z';
    const paid = setup();
    await paid.service.payInstallment('user', 'dps', { ...payment, postedAt });
    expect(firstData(paid.tx.transaction.create)).toMatchObject({
      date: new Date(postedAt),
    });
    expect(firstData(paid.tx.dpsInstallment.create)).toMatchObject({
      date: new Date('2026-11-16T00:00:00.000Z'),
    });

    const closed = setup();
    await closed.service.close('user', 'dps', {
      ...payment,
      postedAt,
      amount: '9000.00',
      kind: DpsStatus.ENCASHED,
    });
    expect(firstData(closed.tx.transaction.create)).toMatchObject({
      date: new Date(postedAt),
    });
    expect(firstData(closed.tx.dps.update)).toMatchObject({
      closedDate: new Date('2026-11-16T00:00:00.000Z'),
    });
  });

  it('rejects a future or mismatched postedAt', async () => {
    await expect(
      setup().service.payInstallment('user', 'dps', {
        ...payment,
        postedAt: '2026-11-16T07:00:00.000Z',
      }),
    ).rejects.toThrow('future');
    await expect(
      setup().service.close('user', 'dps', {
        ...payment,
        postedAt: '2026-11-12T06:00:00.000Z',
        amount: '9000.00',
        kind: DpsStatus.ENCASHED,
      }),
    ).rejects.toThrow('payment date');
  });

  it('rejects installments and payouts dated before their wallet started', async () => {
    const paid = setup();
    paid.tx.bookWallet.findFirst.mockResolvedValue({
      startsAt: new Date('2026-11-16T12:00:00.000Z'),
      paymentMethod: { name: 'bKash' },
    });
    await expect(
      paid.service.payInstallment('user', 'dps', {
        ...payment,
        postedAt: '2026-11-16T05:30:00.000Z',
      }),
    ).rejects.toThrow("bKash wasn't a wallet");
    expect(paid.tx.transaction.create).not.toHaveBeenCalled();

    const closed = setup();
    closed.tx.bookWallet.findFirst.mockResolvedValue({
      startsAt: new Date('2026-11-16T12:00:00.000Z'),
      paymentMethod: { name: 'bKash' },
    });
    await expect(
      closed.service.close('user', 'dps', {
        ...payment,
        postedAt: '2026-11-16T05:30:00.000Z',
        amount: '9000.00',
        kind: DpsStatus.ENCASHED,
      }),
    ).rejects.toThrow("bKash wasn't a wallet");
    expect(closed.tx.transaction.create).not.toHaveBeenCalled();
  });

  it('reverses only the latest installment and restores its allocation', async () => {
    const dps = { ...original, installments: [installment(1), installment(2)] };
    await expect(
      setup(dps).service.reverseInstallment('user', 'dps', 'i1'),
    ).rejects.toThrow('latest');
    const { service, tx, balance } = setup(dps);
    await service.reverseInstallment('user', 'dps', 'i2');
    expect(tx.allocationBatch.update).toHaveBeenCalledWith({
      where: { id: 'batch' },
      data: { unallocatedAmount: { increment: decimal('5000.00') } },
    });
    expect(tx.transaction.delete).toHaveBeenCalledWith({ where: { id: 't2' } });
    expect(balance.updateBookBalance).toHaveBeenCalled();
  });

  it('closes with an unallocated income payout and reopens by reversing it', async () => {
    const { service, tx, allocation } = setup();
    await service.close('user', 'dps', {
      ...payment,
      amount: '9000.00',
      kind: DpsStatus.ENCASHED,
    });
    expect(firstData(tx.transaction.create)).toMatchObject({
      type: 'INCOME',
      dpsId: 'dps',
    });
    expect(allocation.consumeUnallocated).not.toHaveBeenCalled();
    expect(firstData(tx.dps.update)).toMatchObject({
      status: DpsStatus.ENCASHED,
    });

    await expect(
      setup().service.close('user', 'dps', {
        ...payment,
        amount: '9000.00',
        kind: DpsStatus.MATURED,
      }),
    ).rejects.toThrow('encashed');

    const closed = setup({ ...original, status: DpsStatus.ENCASHED });
    await closed.service.reopen('user', 'dps');
    expect(closed.tx.transaction.delete).toHaveBeenCalledWith({
      where: { id: 'payout' },
    });
    expect(closed.tx.dps.update).toHaveBeenCalledWith({
      where: { id: 'dps' },
      data: { status: DpsStatus.ACTIVE, closedDate: null, payoutAmount: null },
    });
  });

  it('locks the schedule once an installment exists but allows label edits', async () => {
    const dps = { ...original, installments: [installment(1)] };
    await expect(
      setup(dps).service.update('user', 'dps', { tenureMonths: 60 }),
    ).rejects.toThrow('cannot change');
    await expect(
      setup(dps).service.update('user', 'dps', {
        installmentAmount: '5000',
        bankName: 'BRAC Bank',
      }),
    ).resolves.toBeDefined();
  });

  it('deletes a DPS with its history, reversing every linked transaction', async () => {
    const { service, tx, balance } = setup({
      ...original,
      status: DpsStatus.MATURED,
      installments: [installment(1), installment(2)],
    });
    tx.transaction.findMany.mockResolvedValueOnce([
      { id: 't1' },
      { id: 't2' },
      { id: 'payout' },
    ]);
    await expect(service.remove('user', 'dps')).resolves.toEqual({
      id: 'dps',
    });
    expect(tx.transaction.findMany).toHaveBeenCalledWith({
      where: { dpsId: 'dps' },
      select: { id: true },
    });
    expect(tx.transaction.delete).toHaveBeenCalledTimes(3);
    expect(tx.allocationBatch.update).toHaveBeenCalled();
    expect(tx.dps.delete).toHaveBeenCalledWith({ where: { id: 'dps' } });
    expect(balance.updateBookBalance).toHaveBeenCalledWith(tx, 'book');
    expect(tx.$queryRaw).toHaveBeenCalled();
  });

  it('validates create payloads', async () => {
    const valid = {
      bookId: '0f8fad5b-d9cb-469f-a165-70867728950e',
      bankName: '  City Bank ',
      installmentAmount: '5000.00',
      tenureMonths: 60,
      startDate: '2026-01-10',
      interestRate: '8.50',
    };
    const dto = plainToInstance(CreateDpsDto, valid);
    expect(await validate(dto)).toHaveLength(0);
    expect(dto.bankName).toBe('City Bank');
    for (const invalid of [
      { installmentAmount: '12.345' },
      { tenureMonths: 0 },
      { interestRate: '101' },
      { startDate: '10-01-2026' },
    ])
      expect(
        await validate(plainToInstance(CreateDpsDto, { ...valid, ...invalid })),
      ).not.toHaveLength(0);
  });
});
