import { isPgEnabledForModule, isShadowReadEnabled } from './postgres.js';
import { logger } from '../utils/logger.js';
import { appMetrics } from '../utils/metrics.js';

export interface DualReadOptions<T> {
  module: string;
  operation: string;
  companyId?: string;
  mongoRead: () => Promise<T>;
  pgRead: () => Promise<T>;
  summarize?: (value: T) => unknown;
  awaitShadow?: boolean;
}

/**
 * Stage E/F migration router & shadow-read comparator:
 * - When `module` is cut over to PostgreSQL, executes `pgRead` as authoritative.
 * - When DB_BACKEND === 'dual_shadow', executes Mongo authoritative + compares PG asynchronously.
 * - Otherwise executes Mongo cleanly with zero PostgreSQL overhead.
 */
export async function executeWithShadowRead<T>(opts: DualReadOptions<T>): Promise<T> {
  if (isPgEnabledForModule(opts.module)) {
    return opts.pgRead();
  }

  const mongoResult = await opts.mongoRead();
  if (!isShadowReadEnabled()) {
    return mongoResult;
  }

  const runCompare = async () => {
    try {
      const pgResult = await opts.pgRead();
      const summarize = opts.summarize ?? ((val: T) => val);
      const mongoSummary = JSON.stringify(summarize(mongoResult));
      const pgSummary = JSON.stringify(summarize(pgResult));
      if (mongoSummary !== pgSummary) {
        appMetrics.pgShadowMismatchesTotal += 1;
        logger.warn(
          {
            module: opts.module,
            operation: opts.operation,
            companyId: opts.companyId,
            mongoSummary: mongoSummary.slice(0, 300),
            pgSummary: pgSummary.slice(0, 300),
          },
          'Shadow-read variance detected between MongoDB and PostgreSQL'
        );
      }
    } catch (err: unknown) {
      appMetrics.pgShadowMismatchesTotal += 1;
      logger.warn(
        { err, module: opts.module, operation: opts.operation, companyId: opts.companyId },
        'Shadow-read PostgreSQL comparison failed; MongoDB response preserved'
      );
    }
  };

  if (opts.awaitShadow) {
    await runCompare();
  } else {
    void runCompare();
  }

  return mongoResult;
}
