import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { FEES_CATEGORY_NAME } from '../category/fees-category';
import { PrismaService } from './prisma.service';
import { SerialPrismaPg } from './serial-pg-adapter';

/**
 * The disposable PostgreSQL database for the opt-in integration tests. Never `DATABASE_URL`:
 * these tests write and drop data. `LOAN_TEST_DATABASE_URL` is the older name.
 */
export const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ?? process.env.LOAN_TEST_DATABASE_URL;

/** `describe` when a test database is configured, otherwise `describe.skip`. */
export const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

export type TestDatabase = {
  prisma: PrismaService;
  /** Disconnects and drops the schema. */
  drop: () => Promise<void>;
};

/**
 * Creates an isolated schema from the current Prisma schema and a client that uses it, with the
 * same adapter as production. Rows that migrations seed (built-in categories and methods) are
 * not there; add what a test needs with `seedSystemRows`.
 */
export async function createTestDatabase(
  connectionString: string,
  prefix: string,
): Promise<TestDatabase> {
  const schema = `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const admin = new Client({ connectionString });
  await admin.connect();
  let prisma: PrismaClient | undefined;
  const drop = async () => {
    if (prisma) await prisma.$disconnect();
    try {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await admin.end();
    }
  };

  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await admin.query(`SET search_path TO "${schema}"`);
    const output = execFileSync(
      process.execPath,
      [
        resolve('node_modules/prisma/build/index.js'),
        'migrate',
        'diff',
        '--from-empty',
        '--to-schema',
        'src/prisma',
        '--script',
      ],
      { encoding: 'utf8' },
    );
    await admin.query(
      output
        .slice(output.indexOf('-- CreateSchema'))
        .replaceAll('"public"', `"${schema}"`),
    );
    prisma = new PrismaClient({
      adapter: new SerialPrismaPg(
        { connectionString, options: `-c search_path=${schema}` },
        { schema },
      ),
    });
    return { prisma: prisma as PrismaService, drop };
  } catch (error) {
    await drop();
    throw error;
  }
}

/** The built-in rows that the money code looks up, as the migrations seed them. */
export async function seedSystemRows(prisma: PrismaService) {
  await prisma.category.createMany({
    data: [
      {
        id: '14108560-0541-4c8b-86c9-e7b0bd2ddc64',
        name: FEES_CATEGORY_NAME,
        isDefault: true,
        isSystem: true,
      },
      {
        id: '21810011-c156-4f60-a772-768abd6e7566',
        name: 'Emergency repayment',
        isSystem: true,
        isIncome: true,
      },
    ],
  });
  await prisma.paymentMethod.create({
    data: {
      id: 'a70e896c-f9a2-43b8-91c8-2fc537a264f2',
      name: 'Cash',
      isDefault: true,
      isSystem: true,
    },
  });
}
