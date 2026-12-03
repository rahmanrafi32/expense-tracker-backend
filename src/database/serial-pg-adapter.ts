import { PrismaPg } from '@prisma/adapter-pg';

type Adapter = Awaited<ReturnType<PrismaPg['connect']>>;
type Transaction = Awaited<ReturnType<Adapter['startTransaction']>>;
type Queryable = Pick<Transaction, 'queryRaw' | 'executeRaw'>;

/**
 * `PrismaPg`, with each transaction's queries sent one at a time.
 *
 * Prisma loads the relations of an `include` with one query each, all started together. Inside a
 * transaction they share one `pg` connection, which queues them but warns ("Calling
 * client.query() when the client is already executing a query is deprecated") and will throw
 * from pg 9. Remove this once Prisma serializes them itself (prisma/orm#31112).
 */
export class SerialPrismaPg extends PrismaPg {
  override async connect(): Promise<Adapter> {
    const adapter = await super.connect();
    const startTransaction = adapter.startTransaction.bind(
      adapter,
    ) as Adapter['startTransaction'];
    adapter.startTransaction = async (isolationLevel) =>
      oneAtATime(await startTransaction(isolationLevel));
    return adapter;
  }
}

/** Makes `connection` start each query only after the previous one has settled. */
export function oneAtATime<T extends Queryable>(connection: T): T {
  let previous: Promise<unknown> = Promise.resolve();
  const inTurn =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      const result = previous.then(() => run(...args));
      // A failed query must not block the ones after it; its caller still gets the error.
      previous = result.catch(() => undefined);
      return result;
    };
  // `bind` is untyped here (strictBindCallApply is off), hence the casts.
  const queryRaw = connection.queryRaw.bind(
    connection,
  ) as Queryable['queryRaw'];
  const executeRaw = connection.executeRaw.bind(
    connection,
  ) as Queryable['executeRaw'];
  connection.queryRaw = inTurn(queryRaw);
  connection.executeRaw = inTurn(executeRaw);
  return connection;
}
