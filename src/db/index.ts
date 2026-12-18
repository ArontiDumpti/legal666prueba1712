import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export function isSqlConfigured(): boolean {
  if (process.env['DATABASE_URL']) return true;
  return Boolean(
    process.env['SQL_HOST'] &&
      process.env['SQL_USER'] &&
      process.env['SQL_PASSWORD'] &&
      process.env['SQL_DB_NAME'],
  );
}

export const createPool = () => {
  if (!global._postgresPool) {
    const connectionString = process.env['DATABASE_URL'];
    const sslMode = String(process.env['SQL_SSL'] ?? '').trim().toLowerCase();
    const useSsl =
      sslMode === 'true' ||
      sslMode === '1' ||
      sslMode === 'require' ||
      Boolean(connectionString && /sslmode=(require|verify-full|verify-ca)/i.test(connectionString)) ||
      Boolean(connectionString && !/localhost|127\.0\.0\.1|sslmode=disable/i.test(connectionString));

    global._postgresPool = connectionString
      ? new Pool({
          connectionString,
          ssl: useSsl ? { rejectUnauthorized: false } : undefined,
          max: 10,
          connectionTimeoutMillis: 15000,
        })
      : new Pool({
          host: process.env['SQL_HOST'],
          port: process.env['SQL_PORT'] ? Number.parseInt(process.env['SQL_PORT'], 10) : undefined,
          user: process.env['SQL_USER'],
          password: process.env['SQL_PASSWORD'],
          database: process.env['SQL_DB_NAME'],
          ssl: useSsl ? { rejectUnauthorized: false } : undefined,
          max: 10,
          connectionTimeoutMillis: 15000,
        });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
export { pool };
