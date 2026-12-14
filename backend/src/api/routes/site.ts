import type { SiteView, WorkspaceLookup } from "@vyron/shared";
import { Router } from "express";
import type { Core } from "../../core";
import { workspaceSlugOf } from "../middleware";

/**
 * What anyone may ask before signing in: where the installation lives, and
 * whether there is a workspace at an address. The web app asks both when it
 * opens, to decide between the front page, a sign-in page and "create this
 * workspace".
 */
export const siteRoutes = (core: Core): Router => {
  const router = Router();

  router.get("/site", async (_req, res) => {
    const view: SiteView = {
      baseUrl: core.config.appUrl,
      ready: await core.auth.isSetUp(),
      signupOpen: await core.auth.signupOpen(),
    };
    res.json(view);
  });

  /** What is at the address the request named. An address with nothing at it is a normal answer, not an error. */
  router.get("/workspace", (req, res) => {
    const slug = workspaceSlugOf(req);
    const tenant = req.tenant;
    const lookup: WorkspaceLookup = {
      slug,
      workspace:
        tenant && tenant.status !== "deleted"
          ? { slug: tenant.slug, name: tenant.name, settingUp: tenant.status === "provisioning" }
          : null,
    };
    res.json(lookup);
  });

  return router;
};
