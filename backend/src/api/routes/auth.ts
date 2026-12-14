import { toSessionView } from "../../auth/service";
import type { Core } from "../../core";
import { isUsable } from "../../tenancy/tenants";
import { changePasswordSchema, loginSchema, profileSchema, signupSchema } from "@vyron/shared";
import { Router } from "express";
import type { Limiters } from "../app";
import {
  clearSessionCookie,
  parse,
  rateLimit,
  requireSession,
  sessionOf,
  sessionToken,
  setSessionCookie,
  workspaceOf,
  workspaceSlugOf,
} from "../middleware";

/**
 * Creating a workspace, signing in and out, and one's own account. Like every
 * other call, each of these is for the workspace named by the request.
 */
export const authRoutes = (core: Core, limiters: Limiters): Router => {
  const router = Router();
  const byIp = (req: { ip?: string }) => req.ip ?? "unknown";

  /** Creates the workspace at the address the request named, and its first account. */
  router.post("/signup", rateLimit(limiters.signup, byIp), async (req, res) => {
    const slug = workspaceSlugOf(req);
    const input = parse(signupSchema, req.body);
    const { token, session } = await core.auth.signup(slug, input, req.meta);
    setSessionCookie(core, res, token);
    res.status(201).json(toSessionView(session));
  });

  router.post("/login", rateLimit(limiters.login, byIp), async (req, res) => {
    const tenant = workspaceOf(req);
    const input = parse(loginSchema, req.body);
    const { token, session } = await core.auth.login(tenant, input, req.meta);
    setSessionCookie(core, res, token);
    res.json(toSessionView(session));
  });

  router.post("/logout", async (req, res) => {
    const token = sessionToken(req);
    if (token && req.tenant && isUsable(req.tenant)) await core.auth.logout(req.tenant, token);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  router.get("/me", requireSession, (req, res) => {
    res.json(toSessionView(sessionOf(req)));
  });

  router.put("/profile", requireSession, async (req, res) => {
    const session = sessionOf(req);
    const user = await core.auth.updateProfile(session, parse(profileSchema, req.body));
    res.json(toSessionView({ ...session, user }));
  });

  router.post("/password", requireSession, rateLimit(limiters.login, byIp), async (req, res) => {
    await core.auth.changePassword(sessionOf(req), parse(changePasswordSchema, req.body), req.meta);
    res.json({ ok: true });
  });

  return router;
};
