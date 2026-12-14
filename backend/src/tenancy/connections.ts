import { eq } from "drizzle-orm";
import type { AppConfig } from "../config";
import type { KeyProvider } from "../crypto/keys";
import { createHandle, parseMysqlUrl, type Db, type DbHandle } from "../db/mysql";
import { tenantConnections } from "../db/platform/schema";

export type TenantConnection = typeof tenantConnections.$inferSelect;

/** Context strings bind each wrapped secret to its purpose and tenant. */
export const tenantDbPasswordContext = (tenantId: string) => `tenant-db-password:${tenantId}`;
export const tenantDataKeyContext = (tenantId: string) => `tenant-data-key:${tenantId}`;

interface Entry {
  handle: DbHandle;
  lastUsed: number;
}

/**
 * Hands out a database handle for a tenant, connecting AS THAT TENANT'S OWN
 * MySQL USER. Because the credentials themselves cannot see other tenants'
 * databases, a bug in a query can never leak across tenants.
 *
 * Where a tenant's database is and how to sign in to it is read from the
 * `tenant_connections` table of the platform database. Pools are small and
 * cached; idle ones are closed so thousands of tenants do not hold thousands of
 * open connections.
 */
export class TenantConnections {
  private readonly entries = new Map<string, Entry>();
  /** Pools being opened right now, so two requests arriving together share one. */
  private readonly opening = new Map<string, Promise<DbHandle>>();
  private readonly dataKeys = new Map<string, Buffer>();
  private readonly endpoint: { host: string; port: number };
  private readonly sweeper: NodeJS.Timeout;

  constructor(
    config: Pick<AppConfig, "database">,
    private readonly platform: Db,
    private readonly keys: KeyProvider,
    private readonly options = { maxPools: 200, idleMs: 5 * 60_000, poolSize: 4 },
  ) {
    const { host, port } = parseMysqlUrl(config.database.url);
    this.endpoint = { host, port };
    this.sweeper = setInterval(() => void this.closeIdle(), 60_000);
    this.sweeper.unref();
  }

  /** The row that says where a tenant's database is, or null if none is registered. */
  async find(tenantId: string): Promise<TenantConnection | null> {
    const [row] = await this.platform
      .select()
      .from(tenantConnections)
      .where(eq(tenantConnections.tenantId, tenantId))
      .limit(1);
    return row ?? null;
  }

  async db(tenantId: string): Promise<Db> {
    return (await this.handle(tenantId)).db;
  }

  /** The tenant's pool as well as its query builder. Migrations need the pool itself. */
  async handle(tenantId: string): Promise<DbHandle> {
    const existing = this.entries.get(tenantId);
    if (existing) {
      existing.lastUsed = Date.now();
      return existing.handle;
    }
    let pending = this.opening.get(tenantId);
    if (!pending) {
      pending = this.open(tenantId).finally(() => this.opening.delete(tenantId));
      this.opening.set(tenantId, pending);
    }
    return pending;
  }

  /** The tenant's data key, unwrapped. Encrypts that tenant's secrets. */
  async dataKey(tenantId: string): Promise<Buffer> {
    const cached = this.dataKeys.get(tenantId);
    if (cached) return cached;
    const connection = await this.require(tenantId);
    const key = await this.keys.unwrap(connection.dataKeyEnc, tenantDataKeyContext(tenantId));
    this.dataKeys.set(tenantId, key);
    return key;
  }

  async close(tenantId: string): Promise<void> {
    const entry = this.entries.get(tenantId);
    this.entries.delete(tenantId);
    this.dataKeys.delete(tenantId);
    await entry?.handle.pool.end().catch(() => {});
  }

  async closeAll(): Promise<void> {
    clearInterval(this.sweeper);
    await Promise.allSettled(this.opening.values());
    await Promise.all([...this.entries.keys()].map((id) => this.close(id)));
  }

  private async open(tenantId: string): Promise<DbHandle> {
    const connection = await this.require(tenantId);
    const password = await this.keys.unwrap(connection.dbPasswordEnc, tenantDbPasswordContext(tenantId));
    const handle = createHandle({
      ...this.endpoint,
      user: connection.dbUser,
      password: password.toString("utf8"),
      database: connection.dbName,
      connectionLimit: this.options.poolSize,
      idleTimeout: 60_000,
    });
    this.entries.set(tenantId, { handle, lastUsed: Date.now() });
    if (this.entries.size > this.options.maxPools) await this.closeLeastRecentlyUsed();
    return handle;
  }

  private async require(tenantId: string): Promise<TenantConnection> {
    const connection = await this.find(tenantId);
    if (!connection) throw new Error(`No database is registered for tenant ${tenantId}`);
    return connection;
  }

  private async closeIdle(): Promise<void> {
    const cutoff = Date.now() - this.options.idleMs;
    for (const [id, entry] of this.entries) {
      if (entry.lastUsed < cutoff) await this.close(id);
    }
  }

  private async closeLeastRecentlyUsed(): Promise<void> {
    let oldest: [string, Entry] | undefined;
    for (const pair of this.entries) {
      if (!oldest || pair[1].lastUsed < oldest[1].lastUsed) oldest = pair;
    }
    if (oldest) await this.close(oldest[0]);
  }
}
