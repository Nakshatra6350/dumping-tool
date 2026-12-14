import { TENANT_HEADER, isWorkspaceSlug, workspaceSlugFromHost } from "@vyron/shared";
import { badRequest } from "../errors";

/**
 * Which workspace a request is for, or null when it names none (the front page).
 *
 * The web app says so itself: it reads the workspace from the address it was
 * opened on (acme.vyrondb.dev gives "acme") and sends it in the X-Tenant header
 * with every call. A request that cannot carry a header, such as a download
 * link, is recognised by the host it was sent to instead.
 *
 * When both are present they must agree. A page opened on one workspace's
 * address has no business naming another, and refusing it means the sign-in
 * cookie of one workspace is never even looked up in another.
 *
 * `domain` is the host name the installation lives on (vyrondb.dev).
 */
export const requestedWorkspace = (
  request: { header: string | undefined; hostname: string | undefined },
  domain: string,
): string | null => {
  const fromHost = request.hostname ? workspaceSlugFromHost(request.hostname, domain) : null;
  if (request.header === undefined) return fromHost;

  const named = request.header.trim().toLowerCase();
  if (!isWorkspaceSlug(named)) {
    throw badRequest("invalid_workspace", `The ${TENANT_HEADER} header is not a workspace address`);
  }
  if (fromHost && fromHost !== named) {
    throw badRequest(
      "workspace_mismatch",
      `The ${TENANT_HEADER} header names a different workspace from the address the request was sent to`,
    );
  }
  return named;
};
