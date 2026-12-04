import {
  ArgumentsHost,
  BadRequestException,
  Logger,
  NotFoundException,
} from '@nestjs/common';

import { AllExceptionsFilter } from './http-exception.filter';

const run = (exception: unknown) => {
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  const host = {
    switchToHttp: () => ({ getResponse: () => ({ status }) }),
  } as unknown as ArgumentsHost;

  new AllExceptionsFilter().catch(exception, host);

  return {
    status: (status.mock.calls[0] as unknown[])[0],
    body: (json.mock.calls[0] as unknown[])[0] as Record<string, unknown>,
  };
};

describe('AllExceptionsFilter', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterAll(() => jest.restoreAllMocks());

  it('hides the message and stack of an unexpected error', () => {
    const error = new Error(
      'Invalid `prisma.user.findUnique()` invocation: secret query detail',
    );

    const { status, body } = run(error);

    expect(status).toBe(500);
    expect(body).toEqual({
      success: false,
      statusCode: 500,
      message: 'Internal server error',
      data: undefined,
    });
    expect(JSON.stringify(body)).not.toContain('prisma');
  });

  it('keeps the message of an HTTP exception', () => {
    const { status, body } = run(new NotFoundException('Goal 1 not found'));

    expect(status).toBe(404);
    expect(body.message).toBe('Goal 1 not found');
  });

  it('joins validation messages', () => {
    const { status, body } = run(
      new BadRequestException(['email must be an email', 'password missing']),
    );

    expect(status).toBe(400);
    expect(body.message).toBe('email must be an email, password missing');
  });
});
