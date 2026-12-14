import fs from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signupSchema, suggestWorkspaceName, workspaceSlugProblem } from "@vyron/shared";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";

/**
 * Infrastructure configuration, read from the environment once at startup.
 *
 * Only things the server needs in order to boot live here: where the database
 * and Redis are, the encryption keys, ports. Product behaviour (storage mode,
 * S3 buckets, sign-ups...) is NOT configured here: it lives in the database
 * and is changed from the admin panel (see settings/ and storage/).
 */

/** Redis key prefix of the request rate limiters (sign-in attempts and the like). */
export const RATE_LIMIT_KEY_PREFIX = "vyron:rl";

const DEV_MASTER_KEY = "vyron-development-master-key-do-not-use-in-production";
const DEV_SIGNING_KEY = "vyron-development-signing-key-do-not-use-in-production";

/** The owner's password in .env.example. Fine on a laptop, and refused anywhere else. */
export const EXAMPLE_OWNER_PASSWORD = "local-owner-passphrase";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

  /**
   * The address people open. It is the front page, where a workspace is chosen
   * or created, and each workspace lives at its own address under it:
   * https://vyrondb.dev serves https://acme.vyrondb.dev. It must therefore be a host
   * name, not an IP address. Also used in emails and to check where requests
   * come from.
   */
  APP_URL: z.url().default("http://localhost:5173"),
  /** Public URL of this API (used for signed local download links). */
  API_URL: z.url().default("http://localhost:4000"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),

  /** Platform database. The user needs CREATE DATABASE / CREATE USER to provision tenants. */
  DATABASE_URL: z.string().default("mysql://root:vyron_dev_root@127.0.0.1:3310/vyron_platform"),
  /** Optional separate, more privileged connection used only for provisioning tenants. */
  DATABASE_ADMIN_URL: z.string().optional(),
  /** Each tenant gets its own database, named <prefix><workspace address>: vyron_t_acme. */
  TENANT_DB_PREFIX: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,23}$/, "lowercase letters, digits and underscores only")
    .default("vyron_t_"),

  REDIS_URL: z.string().default("redis://127.0.0.1:6380"),

  /**
   * Who runs the installation: the address of the workspace that runs the
   * platform, and its owner's sign-in. If the installation has no owner when the
   * server starts, it creates this workspace and account. Once it has one these
   * are ignored, so they are used once per database and never again.
   *
   * Set the address, the email and the password together, or none of them. With
   * none, nothing is created and nobody can use the installation.
   */
  PLATFORM_WORKSPACE: z.string().optional(),
  PLATFORM_OWNER_EMAIL: z.string().optional(),
  PLATFORM_OWNER_PASSWORD: z.string().optional(),
  /** Optional display names. They default to the address ("Acme") and "Platform owner". */
  PLATFORM_WORKSPACE_NAME: z.string().optional(),
  PLATFORM_OWNER_NAME: z.string().optional(),

  /** Root of all encryption (wraps tenant data keys and platform secrets). */
  MASTER_KEY: z.string().min(32).optional(),
  /** Signs session-independent links such as local download URLs. */
  SIGNING_KEY: z.string().min(32).optional(),

  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),

  /** Directory used by the "local disk" storage mode. Relative paths resolve from the repo root. */
  STORAGE_LOCAL_DIR: z.string().default("./data/storage"),

  /**
   * Whether tenant-supplied hosts (S3 endpoints, later database hosts) may point at
   * private or loopback addresses. Must stay off for a hosted, multi-tenant deployment
   * (it prevents server-side request forgery); on for local development and self-hosting.
   */
  ALLOW_PRIVATE_NETWORK_TARGETS: z.stringbool().optional(),

  MAIL_DRIVER: z.enum(["console", "smtp"]).default("console"),
  SMTP_HOST: z.string().default("127.0.0.1"),
  SMTP_PORT: z.coerce.number().int().default(1025),
  SMTP_SECURE: z.stringbool().default(false),
  SMTP_USER: z.string().default(""),
  SMTP_PASS: z.string().default(""),
  MAIL_FROM: z.string().default("Vyron <no-reply@vyron.local>"),

  /**
   * Apply pending database migrations at start-up, to the platform database and to
   * every tenant database. On by default. Set to false to run them as a separate
   * deploy step instead (pnpm db:migrate).
   */
  AUTO_MIGRATE: z.stringbool().optional(),
  /**
   * How many reverse proxies or load balancers are in front of the server. The
   * visitor's address is read from the header they add, and used for rate limits,
   * so this must match reality: too high and the address can be faked, too low
   * and every visitor appears to be the proxy. Defaults to 1 in production.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).optional(),

  /** Where the migration files are, if they have been moved in a packaged deployment. */
  VYRON_MIGRATIONS_DIR: z.string().optional(),
  /** Where the built web app is, if it is not in frontend/dist. */
  VYRON_WEB_DIST_DIR: z.string().optional(),

  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).optional(),

  /** scrypt work factor as a power of two. 17 follows OWASP; tests use a lower value for speed. */
  PASSWORD_HASH_COST: z.coerce.number().int().min(10).max(20).optional(),
});

/** The workspace the server creates at its first start, and that workspace's owner. */
export interface PlatformOwnerSeed {
  /** The workspace's address: "acme" in acme.vyrondb.dev. */
  workspace: string;
  workspaceName: string;
  ownerName: string;
  email: string;
  password: string;
}

export interface AppConfig {
  env: "development" | "test" | "production";
  isProduction: boolean;
  /** Repository (or deployment) root; relative paths resolve from here. */
  rootDir: string;
  /** The front page's address, without a trailing slash. */
  appUrl: string;
  /** The host name workspaces are addressed under: "vyrondb.dev" serves acme.vyrondb.dev. */
  domain: string;
  apiUrl: string;
  apiPort: number;
  database: {
    url: string;
    adminUrl: string;
    tenantPrefix: string;
  };
  redisUrl: string;
  /** Who runs the installation, created at start-up if nobody does yet. Null: nothing is created. */
  platformOwner: PlatformOwnerSeed | null;
  masterKey: string;
  signingKey: string;
  sessionTtlDays: number;
  storage: {
    localDir: string;
  };
  allowPrivateNetworkTargets: boolean;
  mail: {
    driver: "console" | "smtp";
    from: string;
    smtp: { host: string; port: number; secure: boolean; user: string; pass: string };
  };
  autoMigrate: boolean;
  /** Folder holding the `platform` and `tenant` migration sets. */
  migrationsDir: string;
  /** The built web app. When it exists the API serves it, so one container can run everything. */
  webDistDir: string;
  /** Express "trust proxy" value: a number of proxy hops, or only this machine in development. */
  trustProxy: number | "loopback";
  logLevel: string;
  passwordHashCost: number;
}

/**
 * The backend's own folder: the one that holds package.json and migrations/.
 *
 * Found by walking up from this file, never from the working directory, so it is
 * the same when the code runs from src/ in development, from the bundle in
 * dist/ in production, and whatever folder the process was started in.
 */
const findBackendRoot = (): string => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (let dir = here; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "package.json")) && fs.existsSync(path.join(dir, "migrations"))) {
      return dir;
    }
    if (path.dirname(dir) === dir) return path.resolve(here, "..");
  }
};

const BACKEND_ROOT = findBackendRoot();

/**
 * The folder that contains backend/, frontend/ and the .env file: the repository
 * in development, the application folder in a deployment.
 */
export const findWorkspaceRoot = (from: string = BACKEND_ROOT): string => {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    if (path.dirname(dir) === dir) return path.dirname(BACKEND_ROOT);
  }
};

/**
 * Checks that APP_URL can have a workspace address in front of it, and returns
 * the address and the host name workspaces are addressed under.
 */
const workspaceAddressing = (appUrl: string): { appUrl: string; domain: string } => {
  const url = new URL(appUrl);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("APP_URL must start with http:// or https://");
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error("APP_URL must be an address only, with nothing after the host name: https://vyrondb.dev");
  }
  if (isIP(url.hostname.replace(/^\[|\]$/g, ""))) {
    throw new Error(
      "APP_URL must use a host name, not an IP address. Each workspace gets its own address in front of it " +
        "(acme.your-domain), which an IP address cannot have. On your own machine use http://localhost:<port>. " +
        "See docs/DEPLOYMENT.md for a server that has no domain name yet.",
    );
  }
  return { appUrl: url.origin, domain: url.hostname };
};

const present = (value: string | undefined): string | undefined => value?.trim() || undefined;

const ADDRESS_PROBLEMS = {
  too_short: "it is too short",
  too_long: "it is too long",
  invalid: "use lower-case letters, digits and single hyphens",
  reserved: "that name is reserved",
} as const;

const OWNER_VARIABLES: Record<string, string> = {
  name: "PLATFORM_OWNER_NAME",
  workspaceName: "PLATFORM_WORKSPACE_NAME",
  email: "PLATFORM_OWNER_EMAIL",
  password: "PLATFORM_OWNER_PASSWORD",
};

/**
 * Reads who runs the installation from the settings, and checks it by the same
 * rules as someone creating a workspace in the browser. `domain` is the host
 * name the installation lives on.
 */
export const readPlatformOwner = (
  env: {
    PLATFORM_WORKSPACE?: string;
    PLATFORM_WORKSPACE_NAME?: string;
    PLATFORM_OWNER_NAME?: string;
    PLATFORM_OWNER_EMAIL?: string;
    PLATFORM_OWNER_PASSWORD?: string;
  },
  domain: string,
): PlatformOwnerSeed | null => {
  const workspace = present(env.PLATFORM_WORKSPACE)?.toLowerCase();
  const email = present(env.PLATFORM_OWNER_EMAIL);
  const password = env.PLATFORM_OWNER_PASSWORD || undefined;
  if (!workspace && !email && !password) return null;
  if (!workspace || !email || !password) {
    throw new Error(
      "Set PLATFORM_WORKSPACE, PLATFORM_OWNER_EMAIL and PLATFORM_OWNER_PASSWORD together, or none of them.",
    );
  }

  const problem = workspaceSlugProblem(workspace);
  if (problem) {
    throw new Error(
      `PLATFORM_WORKSPACE "${workspace}" cannot be a workspace address: ${ADDRESS_PROBLEMS[problem]}.`,
    );
  }
  const account = signupSchema.safeParse({
    name: present(env.PLATFORM_OWNER_NAME) ?? "Platform owner",
    workspaceName: present(env.PLATFORM_WORKSPACE_NAME) ?? suggestWorkspaceName(workspace),
    email,
    password,
  });
  if (!account.success) {
    const issue = account.error.issues[0]!;
    throw new Error(`${OWNER_VARIABLES[String(issue.path[0])] ?? "The platform owner"}: ${issue.message}`);
  }
  if (password === EXAMPLE_OWNER_PASSWORD && domain !== "localhost") {
    throw new Error(
      "PLATFORM_OWNER_PASSWORD is still the example from .env.example, which is only accepted on localhost. " +
        "Choose a password of your own.",
    );
  }
  return {
    workspace,
    workspaceName: account.data.workspaceName,
    ownerName: account.data.name,
    email: account.data.email,
    password,
  };
};

export const loadConfig = (overrides: Record<string, string | undefined> = {}): AppConfig => {
  const rootDir = findWorkspaceRoot();
  loadDotenv({ path: path.join(rootDir, ".env"), quiet: true });

  const parsed = envSchema.safeParse({ ...process.env, ...overrides });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  const env = parsed.data;
  const isProduction = env.NODE_ENV === "production";

  if (isProduction && (!env.MASTER_KEY || !env.SIGNING_KEY)) {
    throw new Error("MASTER_KEY and SIGNING_KEY are required in production (32+ characters each)");
  }

  const addressing = workspaceAddressing(env.APP_URL);

  return {
    env: env.NODE_ENV,
    isProduction,
    rootDir,
    ...addressing,
    apiUrl: env.API_URL.replace(/\/+$/, ""),
    apiPort: env.API_PORT,
    database: {
      url: env.DATABASE_URL,
      adminUrl: env.DATABASE_ADMIN_URL ?? env.DATABASE_URL,
      tenantPrefix: env.TENANT_DB_PREFIX,
    },
    redisUrl: env.REDIS_URL,
    platformOwner: readPlatformOwner(env, addressing.domain),
    masterKey: env.MASTER_KEY ?? DEV_MASTER_KEY,
    signingKey: env.SIGNING_KEY ?? DEV_SIGNING_KEY,
    sessionTtlDays: env.SESSION_TTL_DAYS,
    storage: {
      localDir: path.resolve(rootDir, env.STORAGE_LOCAL_DIR),
    },
    allowPrivateNetworkTargets: env.ALLOW_PRIVATE_NETWORK_TARGETS ?? !isProduction,
    mail: {
      driver: env.MAIL_DRIVER,
      from: env.MAIL_FROM,
      smtp: {
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
      },
    },
    autoMigrate: env.AUTO_MIGRATE ?? true,
    migrationsDir: env.VYRON_MIGRATIONS_DIR
      ? path.resolve(rootDir, env.VYRON_MIGRATIONS_DIR)
      : path.join(BACKEND_ROOT, "migrations"),
    webDistDir: env.VYRON_WEB_DIST_DIR
      ? path.resolve(rootDir, env.VYRON_WEB_DIST_DIR)
      : path.join(rootDir, "frontend", "dist"),
    trustProxy: env.TRUST_PROXY_HOPS ?? (isProduction ? 1 : "loopback"),
    logLevel: env.LOG_LEVEL ?? (env.NODE_ENV === "test" ? "silent" : isProduction ? "info" : "debug"),
    passwordHashCost: env.PASSWORD_HASH_COST ?? (env.NODE_ENV === "test" ? 12 : 17),
  };
};
