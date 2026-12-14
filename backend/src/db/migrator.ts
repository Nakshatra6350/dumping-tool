import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";

/**
 * Database migrations.
 *
 * A migration is one SQL file in backend/migrations/<set>/, named
 * NNNN_what_it_does.sql. There are two sets:
 *
 *   platform   applied once, to the platform database
 *   tenant     applied to EVERY tenant database
 *
 * Every database keeps its own record of what has been applied to it, in a
 * table called `schema_migrations` (one row per migration: its name, when it
 * ran, how long it took, and a checksum of the file). A migration runs on a
 * database exactly once: at start-up the files are compared with that table
 * and only the missing ones are run, in name order.
 *
 * The SQL files are generated from the schema by drizzle-kit (pnpm db:generate);
 * running them is done here so that the record is readable and so that an
 * edited migration is noticed.
 */

export type MigrationSet = "platform" | "tenant";

export interface Migration {
  /** File name without ".sql", e.g. "0000_initial". Also its identity in schema_migrations. */
  name: string;
  /** SHA-256 of the file, with line endings normalised so it is the same on every OS. */
  checksum: string;
  statements: string[];
}

export interface MigrationResult {
  /** Names of the migrations this run applied, in order. Empty when the database was up to date. */
  applied: string[];
  /** The newest migration recorded in the database after the run. */
  current: string | null;
}

export class MigrationError extends Error {}

/** A migration file is different from the version a database already applied. */
export class MigrationChangedError extends MigrationError {}

const FILE_PATTERN = /^(\d{4}_[a-z0-9_]+)\.sql$/;
const STATEMENT_BREAK = "--> statement-breakpoint";
const RECORD_TABLE = "schema_migrations";
const LOCK_TIMEOUT_SECONDS = 120;

const cache = new Map<string, Migration[]>();

/** Reads a set of migration files, oldest first. */
export const loadMigrations = (migrationsDir: string, set: MigrationSet): Migration[] => {
  const dir = path.join(migrationsDir, set);
  const cached = cache.get(dir);
  if (cached) return cached;
  if (!existsSync(dir)) throw new MigrationError(`Migrations folder not found: ${dir}`);

  const migrations = readdirSync(dir)
    .map((file) => FILE_PATTERN.exec(file))
    .filter((match) => match !== null)
    .map((match) => match[1]!)
    .sort()
    .map((name): Migration => {
      const text = readFileSync(path.join(dir, `${name}.sql`), "utf8").replace(/\r\n/g, "\n");
      return {
        name,
        checksum: createHash("sha256").update(text).digest("hex"),
        statements: text
          .split(STATEMENT_BREAK)
          .map((statement) => statement.trim())
          .filter(Boolean),
      };
    });

  const numbers = migrations.map((m) => m.name.slice(0, 4));
  const duplicate = numbers.find((n, i) => numbers.indexOf(n) !== i);
  if (duplicate) throw new MigrationError(`Two migrations in ${dir} share the number ${duplicate}`);

  cache.set(dir, migrations);
  return migrations;
};

/** The name of the newest migration in a set, which is what an up-to-date database is at. */
export const latestMigration = (migrationsDir: string, set: MigrationSet): string | null =>
  loadMigrations(migrationsDir, set).at(-1)?.name ?? null;

/** Forget cached files. Only tests, which change migration folders while running, need this. */
export const clearMigrationCache = (): void => cache.clear();

const currentDatabase = async (conn: PoolConnection): Promise<string> => {
  const [rows] = await conn.query<RowDataPacket[]>("SELECT DATABASE() AS name");
  return String(rows[0]?.name ?? "");
};

const tableExists = async (conn: PoolConnection, table: string): Promise<boolean> => {
  const [rows] = await conn.query<RowDataPacket[]>(
    "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [table],
  );
  return rows.length > 0;
};

const errorText = (err: unknown): string => {
  const e = err as { sqlMessage?: string; message?: string };
  return e.sqlMessage ?? e.message ?? String(err);
};

/**
 * Brings one database up to date and records each migration it applies.
 *
 * Safe to call from several processes at once (several API servers starting
 * together): a named lock in MySQL lets one of them work while the others
 * wait, and by the time they get the lock there is nothing left to do.
 *
 * MySQL commits each table change as it happens, so a migration that fails
 * half way cannot be rolled back. It is not recorded, the error says which
 * statement failed, and the fix is a manual repair or a corrected migration.
 */
export const runMigrations = async (pool: Pool, migrations: Migration[]): Promise<MigrationResult> => {
  const conn = await pool.getConnection();
  let lock: string | null = null;
  try {
    const database = await currentDatabase(conn);
    lock = `vyron:migrate:${database}`.slice(0, 64);
    const [locked] = await conn.query<RowDataPacket[]>("SELECT GET_LOCK(?, ?) AS ok", [
      lock,
      LOCK_TIMEOUT_SECONDS,
    ]);
    if (Number(locked[0]?.ok) !== 1) {
      lock = null;
      throw new MigrationError(`Timed out waiting for another process to finish migrating ${database}`);
    }

    if (!(await tableExists(conn, RECORD_TABLE))) {
      if (await tableExists(conn, "__drizzle_migrations")) {
        throw new MigrationError(
          `The database ${database} was created by an earlier development version of Vyron. ` +
            "Run `pnpm db:reset` to start again from an empty platform.",
        );
      }
      await conn.query(
        `CREATE TABLE \`${RECORD_TABLE}\` (
           \`name\` varchar(191) NOT NULL,
           \`checksum\` char(64) NOT NULL,
           \`applied_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
           \`duration_ms\` int unsigned NOT NULL,
           PRIMARY KEY (\`name\`)
         )`,
      );
    }

    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT name, checksum FROM \`${RECORD_TABLE}\` ORDER BY name`,
    );
    const recorded = new Map(rows.map((row) => [String(row.name), String(row.checksum)]));

    // A migration that has run must never change afterwards: other databases
    // already have the old version, and they would silently differ.
    for (const migration of migrations) {
      const checksum = recorded.get(migration.name);
      if (checksum !== undefined && checksum !== migration.checksum) {
        throw new MigrationChangedError(
          `Migration ${migration.name} was changed after it was applied to ${database}. ` +
            "Applied migrations must not be edited: restore the file and add a new migration instead.",
        );
      }
    }

    const applied: string[] = [];
    for (const migration of migrations) {
      if (recorded.has(migration.name)) continue;
      const started = Date.now();
      for (const [index, statement] of migration.statements.entries()) {
        try {
          await conn.query(statement);
        } catch (err) {
          throw new MigrationError(
            `Migration ${migration.name} failed on ${database} at statement ${index + 1} of ` +
              `${migration.statements.length}: ${errorText(err)}`,
          );
        }
      }
      await conn.query(`INSERT INTO \`${RECORD_TABLE}\` (name, checksum, duration_ms) VALUES (?, ?, ?)`, [
        migration.name,
        migration.checksum,
        Date.now() - started,
      ]);
      recorded.set(migration.name, migration.checksum);
      applied.push(migration.name);
    }

    // Names sort in the order they were created, so the greatest one is the newest.
    const current = [...recorded.keys()].sort().at(-1) ?? null;
    return { applied, current };
  } finally {
    if (lock) await conn.query("SELECT RELEASE_LOCK(?)", [lock]).catch(() => {});
    conn.release();
  }
};

export interface AppliedMigration {
  name: string;
  appliedAt: Date;
  durationMs: number;
}

/** What a database's own record says has been applied to it, oldest first. */
export const appliedMigrations = async (pool: Pool): Promise<AppliedMigration[]> => {
  const conn = await pool.getConnection();
  try {
    if (!(await tableExists(conn, RECORD_TABLE))) return [];
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT name, applied_at AS appliedAt, duration_ms AS durationMs FROM \`${RECORD_TABLE}\` ORDER BY name`,
    );
    return rows.map((row) => ({
      name: String(row.name),
      appliedAt: row.appliedAt as Date,
      durationMs: Number(row.durationMs),
    }));
  } finally {
    conn.release();
  }
};
