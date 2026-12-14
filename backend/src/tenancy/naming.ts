import { createHash } from "node:crypto";

/** MySQL does not accept user names longer than this. */
const MAX_USER_LENGTH = 32;

/**
 * The name of a workspace's database: the configured prefix followed by the
 * workspace's address, with hyphens written as underscores.
 *
 *   ("vyron_t_", "acme")       "vyron_t_acme"
 *   ("vyron_t_", "acme-corp")  "vyron_t_acme_corp"
 *
 * Addresses cannot contain underscores, so two addresses never share a name.
 */
export const tenantDbName = (prefix: string, slug: string): string => `${prefix}${slug.replace(/-/g, "_")}`;

/**
 * The MySQL user that owns a workspace's database. It is named after the
 * database whenever that fits; a longer name is cut short and ends with a few
 * characters of its hash, which keeps it unique and the same every time.
 */
export const tenantDbUser = (dbName: string): string => {
  if (dbName.length <= MAX_USER_LENGTH) return dbName;
  const digest = createHash("sha256").update(dbName).digest("hex").slice(0, 8);
  return `${dbName.slice(0, MAX_USER_LENGTH - digest.length - 1)}_${digest}`;
};
