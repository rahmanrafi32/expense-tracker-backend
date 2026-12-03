import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateWalletDto } from './create-wallet.dto';
import { UpdateWalletDto } from './update-wallet.dto';

const BOOK = '7b0c5f0e-2f1a-4a8e-9a55-0f3c1d2e4b6a';
const METHOD = '99348009-2d8d-4617-b56a-2871ec12b13d';

async function errors(
  cls: typeof CreateWalletDto | typeof UpdateWalletDto,
  body: object,
) {
  const dto: object = plainToInstance(cls as typeof CreateWalletDto, body);
  return { dto, errors: (await validate(dto)).map((e) => e.property) };
}

describe('CreateWalletDto', () => {
  it('takes a name and trims it', async () => {
    const { dto, errors: invalid } = await errors(CreateWalletDto, {
      bookId: BOOK,
      name: '  City Bank ',
    });
    expect(invalid).toEqual([]);
    expect(dto).toMatchObject({ name: 'City Bank' });
  });

  it('needs a name unless the deprecated payment method is sent', async () => {
    expect((await errors(CreateWalletDto, { bookId: BOOK })).errors).toEqual([
      'name',
    ]);
    expect(
      (await errors(CreateWalletDto, { bookId: BOOK, name: '   ' })).errors,
    ).toEqual(['name']);
    expect(
      (await errors(CreateWalletDto, { bookId: BOOK, paymentMethodId: METHOD }))
        .errors,
    ).toEqual([]);
  });

  it('rejects a name over 50 characters', async () => {
    expect(
      (await errors(CreateWalletDto, { bookId: BOOK, name: 'x'.repeat(51) }))
        .errors,
    ).toEqual(['name']);
  });
});

describe('UpdateWalletDto', () => {
  it('accepts a trimmed new name and rejects an empty one', async () => {
    const { dto, errors: invalid } = await errors(UpdateWalletDto, {
      name: ' Pocket cash ',
    });
    expect(invalid).toEqual([]);
    expect(dto).toMatchObject({ name: 'Pocket cash' });
    expect((await errors(UpdateWalletDto, { name: '' })).errors).toEqual([
      'name',
    ]);
  });
});
