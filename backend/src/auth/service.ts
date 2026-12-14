import {
  isLocale,
  isRole,
  isValidTimeZone,
  permissionsFor,
  workspaceUrl,
  type ChangePasswordInput,
  type LoginInput,
  type ProfileInput,
  type Role,
  type SessionView,
  type SignupInput,
  type UserView,
} from "@vyron/shared";
import { and, eq, gt, ne } from "drizzle-orm";
import { SYSTEM_ACTOR, type Actor, type AuditService } from "../audit/service";
import type { AppConfig, PlatformOwnerSeed } from "../config";
import { hashPassword, needsRehash, verifyPassword } from "../crypto/passwords";
import { randomToken, sha256Hex } from "../crypto/tokens";
import type { Db } from "../db/mysql";
import type { DataScope } from "../db/scope";
import { sessions, users } from "../db/tenant/schema";
import { AppError, badRequest, forbidden } from "../errors";
import { newId } from "../ids";
import type { Logger } from "../logger";
import type { Mailer } from "../mail/mailer";
import { welcomeEmail } from "../mail/templates";
import type { SettingsService } from "../settings/service";
import { toTenantView, type TenantRecord, type TenantService } from "../tenancy/tenants";

export type UserRecord = typeof users.$inferSelect;

/** Where a request came from; copied onto audit entries and sessions. */
export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}

/** An authenticated request: who, in which workspace, with which role. */
export interface SessionContext {
  sessionId: string;
  user: UserRecord;
  tenant: TenantRecord;
  role: Role;
  /** May open the platform console: an owner of the workspace that runs the installation. */
  isPlatformAdmin: boolean;
}

export const toUserView = (u: UserRecord, isPlatformAdmin: boolean): UserView => ({
  id: u.id,
  email: u.email,
  name: u.name,
  locale: isLocale(u.locale) ? u.locale : "en",
  timezone: u.timezone,
  isPlatformAdmin,
  createdAt: u.createdAt.toISOString(),
});

export const toSessionView = (s: SessionContext): SessionView => ({
  user: toUserView(s.user, s.isPlatformAdmin),
  tenant: toTenantView(s.tenant),
  role: s.role,
  permissions: [...permissionsFor(s.role)],
});

export const actorFromSession = (s: SessionContext, meta: RequestMeta): Actor => ({
  type: "user",
  id: s.user.id,
  label: s.user.email,
  ...meta,
});

/** The platform owner acting through the platform console. */
export const platformActor = (s: SessionContext, meta: RequestMeta): Actor => ({
  type: "platform",
  id: s.user.id,
  label: s.user.email,
  ...meta,
});

const sessionContext = (
  sessionId: string,
  user: UserRecord,
  tenant: TenantRecord,
  role: Role,
): SessionContext => ({
  sessionId,
  user,
  tenant,
  role,
  isPlatformAdmin: tenant.isPlatform === true && role === "owner",
});

/** What a new workspace's first account is created from. */
interface FirstAccount {
  workspaceName: string;
  name: string;
  email: string;
  password: string;
  locale?: string;
  timezone?: string;
}

/** What checking for the platform owner at start-up found, or did. */
export type PlatformOwnerState =
  /** The installation already had its owner. Nothing was done. */
  | { state: "ready" }
  /** It had none, and the workspace and account were created from the settings. */
  | { state: "created"; tenant: TenantRecord }
  /** It has none, and another server is creating it at this moment. */
  | { state: "pending" }
  /** It has none and the settings name nobody, so the installation stays closed. */
  | { state: "not_configured" };

const LAST_SEEN_INTERVAL_MS = 5 * 60_000;
// A real hash to verify against when the email is unknown, so timing does not reveal which emails exist.
let dummyHash: Promise<string> | null = null;

interface Dependencies {
  config: Pick<AppConfig, "sessionTtlDays" | "passwordHashCost" | "appUrl">;
  /** The platform's own audit trail (see db/scope.ts). */
  platform: DataScope;
  tenants: TenantService;
  audit: AuditService;
  settings: SettingsService;
  mailer: Mailer;
  log: Logger;
}

/**
 * Accounts and sign-in.
 *
 * Accounts and sessions live in the workspace's own database, never in the
 * platform database. Every method therefore works inside one workspace, which
 * the caller has already identified from the request (see tenancy/address.ts).
 * The same email in two workspaces is two separate accounts.
 */
export class AuthService {
  constructor(private readonly deps: Dependencies) {}

  /**
   * Whether the installation has its owner: the workspace whose owners run the
   * platform. Until it has, nobody can sign in or create anything.
   */
  isSetUp(): Promise<boolean> {
    return this.deps.tenants.hasPlatformTenant();
  }

  /**
   * Whether a new workspace can be created right now: the installation has to
   * be set up, and the platform owner has to allow it (the `signup.enabled`
   * setting).
   */
  async signupOpen(): Promise<boolean> {
    if (!(await this.isSetUp())) return false;
    return (await this.deps.settings.platformValue("signup.enabled")).value;
  }

  /**
   * Makes sure the installation has its owner. Called every time the server
   * starts.
   *
   * If a platform workspace exists, nothing happens, whatever the settings say:
   * they are used once, to create it, and never to change it. If none exists and
   * the settings name one, the workspace is created with its own database, and
   * its owner inside it. If the settings name nobody, the installation stays
   * closed.
   *
   * This is the only way a platform workspace comes into being. No request can
   * create one, so whoever reaches a new installation first gains nothing.
   */
  async ensurePlatformOwner(seed: PlatformOwnerSeed | null): Promise<PlatformOwnerState> {
    if (await this.isSetUp()) return { state: "ready" };
    if (!seed) return { state: "not_configured" };
    try {
      const { tenant } = await this.createWorkspace(
        seed.workspace,
        {
          workspaceName: seed.workspaceName,
          name: seed.ownerName,
          email: seed.email,
          password: seed.password,
        },
        { platform: true, actor: () => SYSTEM_ACTOR },
      );
      return { state: "created", tenant };
    } catch (err) {
      if (!(err instanceof AppError) || !["workspace_exists", "platform_exists"].includes(err.code)) {
        throw err;
      }
      // Several servers started together and another one got there first.
      if (await this.isSetUp()) return { state: "ready" };
      const holder = await this.deps.tenants.findBySlug(seed.workspace);
      if (holder?.status === "provisioning") return { state: "pending" };
      throw new Error(
        `The platform workspace "${seed.workspace}" (PLATFORM_WORKSPACE) could not be created: ${err.message}.`,
        { cause: err },
      );
    }
  }

  /**
   * Creates a workspace at the given address, with its own database, and its
   * first account, who becomes its owner and is signed in.
   */
  async signup(
    slug: string,
    input: SignupInput,
    meta: RequestMeta,
  ): Promise<{ token: string; session: SessionContext }> {
    if (!(await this.isSetUp())) {
      throw forbidden("setup_required", "This installation has not been set up yet");
    }
    if (!(await this.signupOpen())) {
      throw forbidden("signup_disabled", "New sign-ups are currently closed");
    }

    const { tenant, user, scope } = await this.createWorkspace(slug, input, {
      platform: false,
      actor: (owner) => ({ type: "user", id: owner.id, label: owner.email, ...meta }),
    });
    const { token, sessionId } = await this.createSession(scope.db, user.id, meta);
    return { token, session: sessionContext(sessionId, user, tenant, "owner") };
  }

  /**
   * A workspace and its owner, created together and recorded. `actor` is who
   * the workspace's own trail says did it: the new owner when they signed up,
   * the system when the server created it from its settings.
   */
  private async createWorkspace(
    slug: string,
    account: FirstAccount,
    options: { platform: boolean; actor: (owner: UserRecord) => Actor },
  ): Promise<{ tenant: TenantRecord; user: UserRecord; scope: DataScope }> {
    const { config, tenants, audit } = this.deps;

    // The owner is created while the workspace is still being set up, so a
    // workspace is never opened for use without anyone who can sign in to it.
    const userId = newId();
    const tenant = await tenants.provision(
      { slug, name: account.workspaceName, platform: options.platform },
      async (_tenant, { db }) => {
        await db.insert(users).values({
          id: userId,
          email: account.email,
          name: account.name,
          passwordHash: await hashPassword(account.password, config.passwordHashCost),
          role: "owner",
          locale: account.locale ?? "en",
          timezone: account.timezone && isValidTimeZone(account.timezone) ? account.timezone : "UTC",
        });
      },
    );

    const scope = await tenants.scope(tenant);
    const user = (await this.findUser(scope.db, userId))!;
    const actor = options.actor(user);

    await audit.record(scope, {
      actor,
      action: "workspace.created",
      targetType: "tenant",
      targetId: tenant.id,
      metadata: { name: tenant.name, address: tenant.slug },
    });
    await audit.record(scope, { actor, action: "auth.signup", targetType: "user", targetId: user.id });
    // The platform's own trail notes that a workspace appeared, and names nobody:
    // who created it is in the workspace's trail, and people never appear in the
    // platform database.
    await audit.record(this.deps.platform, {
      actor: SYSTEM_ACTOR,
      action: "workspace.created",
      targetType: "tenant",
      targetId: tenant.id,
      metadata: { workspace: tenant.slug, name: tenant.name, runsPlatform: tenant.isPlatform === true },
    });

    // A failed welcome email must not fail the creation.
    this.deps.mailer
      .send({
        to: user.email,
        ...welcomeEmail(user.locale, {
          name: user.name,
          workspace: tenant.name,
          workspaceUrl: workspaceUrl(config.appUrl, tenant.slug),
        }),
      })
      .catch((err) => this.deps.log.warn({ err }, "could not send welcome email"));

    return { tenant, user, scope };
  }

  async login(
    tenant: TenantRecord,
    input: LoginInput,
    meta: RequestMeta,
  ): Promise<{ token: string; session: SessionContext }> {
    const { config, tenants, audit } = this.deps;
    const scope = await tenants.scope(tenant);
    // One answer for a wrong password and for an email nobody has, so neither can be probed.
    const invalid = () => new AppError(401, "invalid_credentials", "Incorrect email or password");

    const [user] = await scope.db.select().from(users).where(eq(users.email, input.email)).limit(1);
    if (!user || !isRole(user.role)) {
      dummyHash ??= hashPassword("vyron-timing-equaliser", config.passwordHashCost);
      await verifyPassword(input.password, await dummyHash);
      throw invalid();
    }

    if (!(await verifyPassword(input.password, user.passwordHash))) {
      await audit.record(scope, {
        actor: { type: "user", id: user.id, label: user.email, ...meta },
        action: "auth.login_failed",
        targetType: "user",
        targetId: user.id,
      });
      throw invalid();
    }

    const updates: Partial<UserRecord> = { lastLoginAt: new Date() };
    if (needsRehash(user.passwordHash, config.passwordHashCost)) {
      updates.passwordHash = await hashPassword(input.password, config.passwordHashCost);
    }
    await scope.db.update(users).set(updates).where(eq(users.id, user.id));

    const { token, sessionId } = await this.createSession(scope.db, user.id, meta);
    const session = sessionContext(sessionId, user, tenant, user.role);
    await audit.record(scope, {
      actor: actorFromSession(session, meta),
      action: "auth.login",
      targetType: "user",
      targetId: user.id,
    });

    return { token, session };
  }

  async logout(tenant: TenantRecord, token: string): Promise<void> {
    const db = await this.deps.tenants.db(tenant);
    await db.delete(sessions).where(eq(sessions.tokenHash, sha256Hex(token)));
  }

  /**
   * Turns a session cookie into who is asking, or null if it is missing,
   * expired or revoked. The token is only ever looked up in the database of the
   * workspace the request named, so one workspace's cookie means nothing in
   * another.
   */
  async resolve(tenant: TenantRecord, token: string): Promise<SessionContext | null> {
    const db = await this.deps.tenants.db(tenant);
    const [row] = await db
      .select({ session: sessions, user: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, sha256Hex(token)), gt(sessions.expiresAt, new Date())))
      .limit(1);

    if (!row || !isRole(row.user.role)) return null;

    if (Date.now() - row.session.lastSeenAt.getTime() > LAST_SEEN_INTERVAL_MS) {
      void db
        .update(sessions)
        .set({ lastSeenAt: new Date() })
        .where(eq(sessions.id, row.session.id))
        .catch(() => {});
    }
    return sessionContext(row.session.id, row.user, tenant, row.user.role);
  }

  /** Changes the password and signs out every other session of this user. */
  async changePassword(
    session: SessionContext,
    input: ChangePasswordInput,
    meta: RequestMeta,
  ): Promise<void> {
    const { config, tenants, audit } = this.deps;
    const scope = await tenants.scope(session.tenant);
    const user = (await this.findUser(scope.db, session.user.id))!;
    if (!(await verifyPassword(input.currentPassword, user.passwordHash))) {
      throw badRequest("wrong_password", "Your current password is incorrect", {
        currentPassword: "Your current password is incorrect",
      });
    }
    await scope.db
      .update(users)
      .set({
        passwordHash: await hashPassword(input.newPassword, config.passwordHashCost),
        updatedAt: new Date(),
      })
      .where(eq(users.id, user.id));
    await scope.db
      .delete(sessions)
      .where(and(eq(sessions.userId, user.id), ne(sessions.id, session.sessionId)));
    await audit.record(scope, {
      actor: actorFromSession(session, meta),
      action: "auth.password_changed",
      targetType: "user",
      targetId: user.id,
    });
  }

  async updateProfile(session: SessionContext, input: ProfileInput): Promise<UserRecord> {
    const db = await this.deps.tenants.db(session.tenant);
    await db
      .update(users)
      .set({ name: input.name, locale: input.locale, timezone: input.timezone, updatedAt: new Date() })
      .where(eq(users.id, session.user.id));
    return (await this.findUser(db, session.user.id))!;
  }

  private async findUser(db: Db, id: string): Promise<UserRecord | null> {
    const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    return row ?? null;
  }

  private async createSession(db: Db, userId: string, meta: RequestMeta) {
    const token = randomToken(32);
    const sessionId = newId();
    await db.insert(sessions).values({
      id: sessionId,
      tokenHash: sha256Hex(token),
      userId,
      ip: meta.ip,
      userAgent: meta.userAgent?.slice(0, 255) ?? null,
      expiresAt: new Date(Date.now() + this.deps.config.sessionTtlDays * 86_400_000),
    });
    return { token, sessionId };
  }
}
