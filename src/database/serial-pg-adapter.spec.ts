import { oneAtATime } from './serial-pg-adapter';

type Query = { sql: string; args: unknown[]; argTypes: unknown[] };
const query = (sql: string): Query => ({ sql, args: [], argTypes: [] });

/** A connection that records how many queries run at once and in what order they start. */
function connection(fail: string[] = []) {
  let running = 0;
  const seen = { most: 0, started: [] as string[] };
  const run = async (q: Query) => {
    running += 1;
    seen.most = Math.max(seen.most, running);
    seen.started.push(q.sql);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running -= 1;
    if (fail.includes(q.sql)) throw new Error(`${q.sql} failed`);
    return q.sql;
  };
  return {
    seen,
    conn: {
      queryRaw: jest.fn(run),
      executeRaw: jest.fn(async (q: Query) => (await run(q)).length),
    },
  };
}

describe('oneAtATime', () => {
  it('starts each query after the previous one, in call order', async () => {
    const { conn, seen } = connection();
    const tx = oneAtATime(conn as never) as unknown as typeof conn;

    const results = await Promise.all([
      tx.queryRaw(query('a')),
      tx.executeRaw(query('bb')),
      tx.queryRaw(query('c')),
    ]);

    expect(results).toEqual(['a', 2, 'c']);
    expect(seen.most).toBe(1);
    expect(seen.started).toEqual(['a', 'bb', 'c']);
  });

  it('still runs the next queries after one fails, and reports the failure', async () => {
    const { conn, seen } = connection(['a']);
    const tx = oneAtATime(conn as never) as unknown as typeof conn;

    const [first, second] = await Promise.allSettled([
      tx.queryRaw(query('a')),
      tx.queryRaw(query('b')),
    ]);

    expect(first).toMatchObject({ status: 'rejected' });
    expect(second).toEqual({ status: 'fulfilled', value: 'b' });
    expect(seen.most).toBe(1);
  });
});
