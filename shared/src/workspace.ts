/**
 * Workspace addresses.
 *
 * Every workspace has a short address of its own, such as "acme". It is three
 * things at once:
 *
 *   - the first part of the web address people open     acme.vyrondb.dev
 *   - what the web app sends with every API call        X-Tenant: acme
 *   - the name of the workspace's own database          vyron_t_acme
 *
 * The server and the web app both use the rules in this file, so they cannot
 * disagree about what an address means.
 */

/** The request header that says which workspace an API call is for. */
export const TENANT_HEADER = "X-Tenant";

export const WORKSPACE_SLUG_MIN = 3;
export const WORKSPACE_SLUG_MAX = 30;

/** Lower-case letters and digits, in groups joined by single hyphens. */
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Addresses that would be mistaken for part of Vyron itself. */
const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "account",
  "admin",
  "api",
  "app",
  "assets",
  "auth",
  "billing",
  "blog",
  "cdn",
  "vyron",
  "vyrondb",
  "docs",
  "ftp",
  "help",
  "localhost",
  "login",
  "mail",
  "platform",
  "root",
  "signup",
  "smtp",
  "static",
  "status",
  "support",
  "system",
  "www",
]);

export type WorkspaceSlugProblem = "too_short" | "too_long" | "invalid" | "reserved";

/** Why a text cannot be a workspace address, or null when it can. */
export const workspaceSlugProblem = (slug: string): WorkspaceSlugProblem | null => {
  if (slug.length < WORKSPACE_SLUG_MIN) return "too_short";
  if (slug.length > WORKSPACE_SLUG_MAX) return "too_long";
  if (!SLUG_PATTERN.test(slug)) return "invalid";
  if (RESERVED_SLUGS.has(slug)) return "reserved";
  return null;
};

export const isWorkspaceSlug = (value: unknown): value is string =>
  typeof value === "string" && workspaceSlugProblem(value) === null;

/** An address to suggest for a workspace name: "Acme Corp." becomes "acme-corp". */
export const suggestWorkspaceSlug = (name: string): string =>
  name
    // Split accented letters into letter + accent, then drop the accents.
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, WORKSPACE_SLUG_MAX)
    .replace(/^-+|-+$/g, "");

/** A name to start from, taken from an address: "acme-corp" becomes "Acme Corp". */
export const suggestWorkspaceName = (slug: string): string =>
  slug
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

/**
 * The workspace a host name belongs to, or null when it is not a workspace's
 * address. `domain` is the host name the installation itself lives on:
 *
 *   ("acme.vyrondb.dev", "vyrondb.dev")    "acme"
 *   ("vyrondb.dev", "vyrondb.dev")         null    the front page
 *   ("www.vyrondb.dev", "vyrondb.dev")     null    a reserved name
 *
 * Pass host names without a port.
 */
export const workspaceSlugFromHost = (hostname: string, domain: string): string | null => {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  const base = domain.trim().toLowerCase();
  if (!base || !host.endsWith(`.${base}`)) return null;
  const label = host.slice(0, -(base.length + 1));
  return isWorkspaceSlug(label) ? label : null;
};

/**
 * The web address of a workspace, given the installation's own address:
 * ("https://vyrondb.dev", "acme") gives "https://acme.vyrondb.dev". The scheme and
 * port are kept, so it works the same for http://localhost:5173.
 */
export const workspaceUrl = (baseUrl: string, slug: string): string => {
  const url = new URL(baseUrl);
  url.hostname = `${slug}.${url.hostname}`;
  return url.origin;
};
