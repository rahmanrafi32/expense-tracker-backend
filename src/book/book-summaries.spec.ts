import { NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DpsService } from '../dps/dps.service';
import { EmergencyService } from '../emergency-funds/emergency-funds.service';
import { RecurringExpenseService } from '../recurring-expense/recurring-expense.service';
import { BookSummariesService } from './book-summaries.service';
import { BookSummariesQueryDto } from './dto/book-summaries-query.dto';

function setup() {
  const recurring = { getSummary: jest.fn().mockResolvedValue({ bills: 2 }) };
  const dps = { summary: jest.fn().mockResolvedValue({ activeCount: 1 }) };
  const emergency = { getSummary: jest.fn().mockResolvedValue({ owed: '5' }) };
  const service = new BookSummariesService(
    recurring as unknown as RecurringExpenseService,
    dps as unknown as DpsService,
    emergency as unknown as EmergencyService,
  );
  return { service, recurring, dps, emergency };
}

describe('GET /books/:id/summaries', () => {
  it('returns only the summaries asked for, for the signed-in user', async () => {
    const { service, recurring, dps, emergency } = setup();
    await expect(
      service.find('user', 'book', ['recurring', 'dps']),
    ).resolves.toEqual({ recurring: { bills: 2 }, dps: { activeCount: 1 } });
    expect(recurring.getSummary).toHaveBeenCalledWith('user', 'book');
    expect(dps.summary).toHaveBeenCalledWith('user', 'book');
    expect(emergency.getSummary).not.toHaveBeenCalled();
  });

  it('fails as a whole, so a missing summary never looks like an empty one', async () => {
    const { service, dps } = setup();
    dps.summary.mockRejectedValue(new NotFoundException());
    await expect(
      service.find('user', 'book', ['recurring', 'dps']),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  const errorsOf = (query: object) =>
    validate(plainToInstance(BookSummariesQueryDto, query));

  it('reads a comma-separated list', async () => {
    const query = plainToInstance(BookSummariesQueryDto, {
      include: 'recurring,dps,emergency',
    });
    expect(query.include).toEqual(['recurring', 'dps', 'emergency']);
    expect(await validate(query)).toHaveLength(0);
  });

  it.each([{}, { include: '' }, { include: 'dps,dps' }, { include: 'loans' }])(
    'rejects %j',
    async (query) => {
      expect(await errorsOf(query)).not.toHaveLength(0);
    },
  );
});
