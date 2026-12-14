import {
  workspaceSlugFromHost,
  workspaceUrl,
  type SiteView,
  type WorkspaceLookup,
  type WorkspaceView,
} from "@vyron/shared";
import { createContext, useContext, type ReactNode } from "react";
import { api, setApiWorkspace } from "../lib/api";
import { currentLocale } from "../lib/i18n";

/**
 * Where this page is.
 *
 * Every workspace has an address of its own (acme.vyrondb.dev). The app reads the
 * workspace from the address it was opened on and sends it with every API call.
 * The installation's own address (vyrondb.dev) belongs to no workspace: it is the
 * front page, where a workspace is chosen or created.
 */
export interface Place {
  site: SiteView;
  /** The workspace this address belongs to ("acme"), or null on the front page. */
  slug: string | null;
}

export const PLACE_QUERY_KEY = ["place"] as const;
export const WORKSPACE_QUERY_KEY = ["workspace"] as const;

/**
 * Asks the server where the installation lives, works out from that which
 * workspace this address is, and tells the API client, so that everything
 * loaded afterwards is asked of the right workspace.
 */
export const fetchPlace = async (): Promise<Place> => {
  const site = await api.get<SiteView>("/site");
  const slug = workspaceSlugFromHost(window.location.hostname, new URL(site.baseUrl).hostname);
  setApiWorkspace(slug);
  return { site, slug };
};

/** The workspace at this address, or null when there is none (yet). */
export const fetchWorkspace = async (): Promise<WorkspaceView | null> =>
  (await api.get<WorkspaceLookup>("/workspace")).workspace;

export const PlaceContext = createContext<Place | null>(null);
export const WorkspaceContext = createContext<WorkspaceView | null>(null);

export const usePlace = (): Place => {
  const place = useContext(PlaceContext);
  if (!place) throw new Error("usePlace used before the app knows where it is");
  return place;
};

/** The workspace at this address. Only for pages shown once it is known to exist. */
export const useWorkspace = (): WorkspaceView => {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("useWorkspace used outside a workspace's pages");
  return workspace;
};

/** A workspace's address as people read it: "acme.vyrondb.dev". */
export const workspaceAddress = (site: SiteView, slug: string): string =>
  new URL(workspaceUrl(site.baseUrl, slug)).host;

/** The part every workspace address ends with: ".vyrondb.dev". */
export const addressSuffix = (site: SiteView): string => `.${new URL(site.baseUrl).host}`;

/**
 * Goes to another Vyron address (the front page, or a workspace's own address)
 * and takes this device's theme and language along.
 *
 * A browser keeps preferences per address, so without this someone who chose
 * Hindi on the front page would be greeted in English at their workspace. They
 * travel in the part of the address after "#", which is never sent to a server;
 * public/preferences.js picks them up on arrival.
 */
export const goTo = (url: string): void => {
  const carried = new URLSearchParams({
    theme: document.documentElement.dataset.theme ?? "dark",
    lang: currentLocale(),
  });
  window.location.assign(`${url}/#${carried.toString()}`);
};

/** A link to the front page, for someone who meant a different workspace. */
export const FrontPageLink = ({ className, children }: { className?: string; children: ReactNode }) => {
  const { site } = usePlace();
  return (
    <a
      className={className}
      href={site.baseUrl}
      onClick={(event) => {
        // Opening in a new tab or window is left to the browser.
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        goTo(site.baseUrl);
      }}
    >
      {children}
    </a>
  );
};
