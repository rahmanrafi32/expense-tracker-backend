import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateEmergencyFundsDto } from './create-emergency-fund.dto';

const BOOK = '7b0c5f0e-2f1a-4a8e-9a55-0f3c1d2e4b6a';
const UCB = '99348009-2d8d-4617-b56a-2871ec12b13d';
const CASH = '3f2b8c1e-6a4d-4e7b-9c1a-2d5e8f0a1b3c';
const MEDICAL = '0d3c4b5a-6e7f-4a8b-9c0d-1e2f3a4b5c6d';

async function invalid(body: object) {
  const dto = plainToInstance(CreateEmergencyFundsDto, body);
  return (await validate(dto, { whitelist: true, forbidNonWhitelisted: true }))
    .map((error) => error.property)
    .sort();
}

const base = {
  bookId: BOOK,
  type: 'WITHDRAWAL',
  amount: '10000.00',
  remark: 'ATM for the hospital',
  walletId: UCB,
  date: '2026-12-10T10:00:00.000Z',
};

describe('CreateEmergencyFundsDto', () => {
  it('takes a cash entry as old apps send it', async () => {
    expect(await invalid({ ...base, categoryId: MEDICAL })).toEqual([]);
  });

  it('takes a transfer withdrawal or repayment, with an optional fee', async () => {
    expect(
      await invalid({
        ...base,
        kind: 'TRANSFER',
        transferToWalletId: CASH,
        fee: '15.00',
      }),
    ).toEqual([]);
    expect(
      await invalid({
        ...base,
        type: 'REPAYMENT',
        kind: 'TRANSFER',
        transferFromWalletId: CASH,
      }),
    ).toEqual([]);
  });

  it('rejects an unknown kind, a bad fee and a wallet that is not an id', async () => {
    expect(
      await invalid({
        ...base,
        kind: 'CARD',
        transferToWalletId: 'cash',
        fee: '-1',
      }),
    ).toEqual(['fee', 'kind', 'transferToWalletId']);
  });
});
