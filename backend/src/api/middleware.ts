import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import type { RequestMeta, SessionContext } from "../auth/service";
import type { Core } from "../core";
import { AppError, badRequest, forbidden, tooManyRequests, unauthorized } from "../errors";
import { requestedWorkspace } from "../tenancy/address";
import { isUsable, type TenantRecord } from "../tenancy/tenants";
import { TENANT_HEADER, roleHas, workspaceUrl, type ApiErrorBody, type Permission } from "@vyron/shared";
import { parseCookie } from "cookie";
import type { ErrorRequestHandler, Request, RequestHandler, Response } from "express";
import { RateLimiterRes, type RateLimiterAbstract } from "rate-limiter-flexible";
import type { z } from "zod";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Unique per request; returned as X-Request-Id and copied onto audit entries. */
      id: string;
      meta: RequestMeta;
      /** The workspace address the request named: in the X-Tenant header, or by the host it was sent to. */
      workspaceSlug?: string;
      /** The workspace at that address, when there is one (in whatever state). */
      tenant?: TenantRecord;
      /** Set when the request carries a session cookie that is valid in that workspace. */
      session?: SessionContext;
    }
  }
}

export const SESSION_COOKIE = "vyron_session";

/** Tags every request with an id and where it came from. */
export const requestContext: RequestHandler = (req, res, next) => {
  req.id = randomUUID();
  req.meta = { ip: req.ip ?? null, userAgent: req.get("user-agent") ?? null, requestId: req.id };
  res.setHeader("X-Request-Id", req.id);
  next();
};

/**
 * Works out which workspace the request is for (see tenancy/address.ts) and
 * looks it up. A request that names no workspace, or one that does not exist,
 * is let through: the routes decide whether they need one.
 */
export const resolveWorkspace =
  (core: Core): RequestHandler =>
  async (req, _res, next) => {
    const slug = requestedWorkspace(
      { header: req.get(TENANT_HEADER), hostname: req.hostname },
      core.config.domain,
    );
    if (slug) {
      req.workspaceSlug = slug;
      req.tenant = (await core.tenants.findBySlug(slug)) ?? undefined;
    }
    next();
  };

/**
 * Cross-site request forgery defence. Browsers attach an Origin header to
 * state-changing requests, and it must be the address of the workspace the
 * request is for: a page on any other site, another workspace's address
 * included, is refused. Requests with no Origin (scripts, tests) carry no
 * ambient cookies from a victim's browser, so they are not a forgery risk.
 */
export const originCheck = (core: Core): RequestHandler => {
  // The API's own address counts too, for when it serves the web app itself.
  const bases = [...new Set([core.config.appUrl, core.config.apiUrl])].filter(
    (base) => !isIP(new URL(base).hostname.replace(/^\[|\]$/g, "")),
  );
  return (req, _res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const origin = req.get("origin");
    if (!origin) return next();
    const slug = req.workspaceSlug;
    const expected = bases.map((base) => (slug ? workspaceUrl(base, slug) : new URL(base).origin));
    if (expected.includes(origin)) return next();
    next(forbidden("bad_origin", "This request did not come from the Vyron app"));
  };
};

/**
 * Resolves the session cookie, if any. Never fails the request by itself. The
 * cookie is only looked up in the workspace the request named, so it is worth
 * nothing anywhere else.
 */
export const loadSession =
  (core: Core): RequestHandler =>
  async (req, _res, next) => {
    const token = sessionToken(req);
    if (token && req.tenant && isUsable(req.tenant)) {
      req.session = (await core.auth.resolve(req.tenant, token)) ?? undefined;
    }
    next();
  };

export const setSessionCookie = (core: Core, res: Response, token: string): void => {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: core.config.appUrl.startsWith("https://"),
    maxAge: core.config.sessionTtlDays * 86_400_000,
    path: "/",
  });
};

export const clearSessionCookie = (res: Response): void => {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
};

export const sessionToken = (req: Request): string | undefined =>
  parseCookie(req.headers.cookie ?? "")[SESSION_COOKIE];

/** The workspace address the request named, for routes that cannot work without one. */
export const workspaceSlugOf = (req: Request): string => {
  if (!req.workspaceSlug) {
    throw badRequest("workspace_required", `Say which workspace this is for in the ${TENANT_HEADER} header`);
  }
  return req.workspaceSlug;
};

export const workspaceNotFound = () =>
  new AppError(404, "workspace_not_found", "There is no workspace at this address");

/** The workspace the request named, which must exist and be open for use. */
export const workspaceOf = (req: Request): TenantRecord => {
  workspaceSlugOf(req);
  if (!req.tenant || !isUsable(req.tenant)) throw workspaceNotFound();
  return req.tenant;
};

/** The authenticated session, for handlers behind `requireSession`. */
export const sessionOf = (req: Request): SessionContext => {
  if (!req.session) throw unauthorized();
  return req.session;
};

export const requireSession: RequestHandler = (req, _res, next) => {
  next(req.session ? undefined : unauthorized());
};

/** Checks a permission on the server. The web app hiding a button is never the protection. */
export const requirePermission =
  (permission: Permission): RequestHandler =>
  (req, _res, next) => {
    if (!req.session) return next(unauthorized());
    if (!roleHas(req.session.role, permission)) return next(forbidden());
    next();
  };

export const requirePlatformAdmin: RequestHandler = (req, _res, next) => {
  if (!req.session) return next(unauthorized());
  if (!req.session.isPlatformAdmin)
    return next(forbidden("platform_only", "This area is for the platform owner"));
  next();
};

/** Changes are refused while a workspace is suspended; reading still works. */
export const requireActiveTenant: RequestHandler = (req, _res, next) => {
  if (!req.session) return next(unauthorized());
  if (req.session.tenant.status !== "active") {
    return next(forbidden("workspace_suspended", "This workspace is suspended, so changes are paused"));
  }
  next();
};

export const rateLimit =
  (limiter: RateLimiterAbstract | null, key: (req: Request) => string): RequestHandler =>
  async (req, res, next) => {
    if (!limiter) return next();
    try {
      await limiter.consume(key(req));
      next();
    } catch (err) {
      if (err instanceof RateLimiterRes) {
        res.setHeader("Retry-After", String(Math.ceil(err.msBeforeNext / 1000)));
        return next(tooManyRequests());
      }
      // If the limiter itself is unavailable, do not take the API down with it.
      next();
    }
  };

/** Validates input with a zod schema and reports problems per field. */
export const parse = <T>(schema: z.ZodType<T>, data: unknown): T => {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const path = issue.path.join(".");
    if (path && !fields[path]) fields[path] = issue.message;
  }
  throw new AppError(400, "validation_failed", result.error.issues[0]?.message ?? "Invalid input", {
    fields,
  });
};

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError(404, "not_found", "Not found"));
};

export const errorHandler =
  (core: Core): ErrorRequestHandler =>
  (err, req, res, _next) => {
    let status = 500;
    let body: ApiErrorBody = {
      error: { code: "internal_error", message: "Something went wrong on our side" },
    };

    if (err instanceof AppError) {
      status = err.status;
      body = { error: { code: err.code, message: err.message, fields: err.fields } };
      if (err.details !== undefined) (body.error as Record<string, unknown>).details = err.details;
    } else if ((err as { type?: string }).type === "entity.parse.failed") {
      status = 400;
      body = { error: { code: "invalid_json", message: "The request body is not valid JSON" } };
    } else if ((err as { type?: string }).type === "entity.too.large") {
      status = 413;
      body = { error: { code: "too_large", message: "The request is too large" } };
    } else {
      // Express and its file server report the caller's mistakes (a file that is
      // not there, an address that cannot be decoded) as errors carrying a 4xx
      // status. Those are answered as such, not as a fault of ours.
      const reported = (err as { statusCode?: unknown; status?: unknown }).statusCode ?? err?.status;
      if (typeof reported === "number" && reported >= 400 && reported < 500) {
        status = reported;
        body =
          status === 404
            ? { error: { code: "not_found", message: "Not found" } }
            : { error: { code: "bad_request", message: "The request could not be understood" } };
      }
    }

    if (status >= 500) core.log.error({ err, requestId: req.id, path: req.path }, "request failed");
    res.status(status).json(body);
  };
