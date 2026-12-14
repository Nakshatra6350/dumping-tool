import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { useEffect } from "react";
import { LogoMark } from "../components/Logo";
import { ToastViewport } from "../components/ui";
import { CreateWorkspacePage } from "../features/auth/CreateWorkspacePage";
import { FrontDoorPage } from "../features/auth/FrontDoorPage";
import { NoWorkspace, NotSetUp, ServerUnreachable, WorkspaceSettingUp } from "../features/shell/StateScreens";
import { ApiError, setUnauthorizedHandler } from "../lib/api";
import i18n, { setLanguage } from "../lib/i18n";
import { toast } from "../lib/toast";
import {
  PLACE_QUERY_KEY,
  PlaceContext,
  WORKSPACE_QUERY_KEY,
  WorkspaceContext,
  fetchPlace,
  fetchWorkspace,
  usePlace,
} from "./place";
import { router } from "./router";
import { SESSION_QUERY_KEY, SessionContext, fetchSession } from "./session";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      // Don't retry what will fail again: missing permission, validation, not found.
      retry: (failures, error) =>
        failures < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    },
  },
});

// If any request finds the session gone, drop it; the router then shows the sign-in page.
setUnauthorizedHandler(() => {
  if (queryClient.getQueryData(SESSION_QUERY_KEY)) {
    queryClient.setQueryData(SESSION_QUERY_KEY, null);
    toast({ type: "info", title: i18n.t("errors.session_expired") });
  }
});

const Splash = () => (
  <div className="boot">
    <div className="boot-pulse">
      <LogoMark size={56} label="Vyron" />
    </div>
  </div>
);

/**
 * The app starts by answering three questions, each of which needs the one
 * before it:
 *
 *   1. Where is this page?            the front page, or a workspace's address
 *   2. Is there a workspace here?     if not, it can be created here
 *   3. Who is signed in to it?        if nobody, the sign-in page
 *
 * Before any of that, an installation that has no owner yet says so: there is
 * nothing to sign in to, and only whoever runs the server can change that.
 */
const Place = () => {
  const place = useQuery({ queryKey: PLACE_QUERY_KEY, queryFn: fetchPlace, staleTime: Infinity });

  if (place.isPending) return <Splash />;
  if (place.isError) {
    return <ServerUnreachable onRetry={() => void place.refetch()} retrying={place.isFetching} />;
  }
  if (!place.data.site.ready) {
    return <NotSetUp onRetry={() => void place.refetch()} retrying={place.isFetching} />;
  }
  return (
    <PlaceContext value={place.data}>{place.data.slug ? <Workspace /> : <FrontDoorPage />}</PlaceContext>
  );
};

const Workspace = () => {
  const { site } = usePlace();
  const workspace = useQuery({
    queryKey: WORKSPACE_QUERY_KEY,
    queryFn: fetchWorkspace,
    staleTime: Infinity,
  });

  if (workspace.isPending) return <Splash />;
  if (workspace.isError) {
    return <ServerUnreachable onRetry={() => void workspace.refetch()} retrying={workspace.isFetching} />;
  }
  if (!workspace.data) return site.signupOpen ? <CreateWorkspacePage /> : <NoWorkspace />;
  if (workspace.data.settingUp) {
    return <WorkspaceSettingUp onRetry={() => void workspace.refetch()} retrying={workspace.isFetching} />;
  }
  return (
    <WorkspaceContext value={workspace.data}>
      <Session />
    </WorkspaceContext>
  );
};

/** Finds out who is signed in, then hands over to the router. */
const Session = () => {
  const {
    data: session,
    isPending,
    isError,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: SESSION_QUERY_KEY,
    queryFn: fetchSession,
    staleTime: Infinity,
  });

  // The signed-in user's saved language wins over the device's.
  useEffect(() => {
    if (session) setLanguage(session.user.locale);
  }, [session?.user.locale]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-run the route guards whenever someone signs in or out. Not while the
  // server is unreachable: "nobody is signed in" would be a guess, and acting on
  // it would send a signed-in person away from the page they asked for.
  useEffect(() => {
    if (!isPending && !isError) void router.invalidate();
  }, [session, isPending, isError]);

  if (isPending) return <Splash />;

  // The server did not answer. Sending someone who is signed in to the sign-in page would be wrong.
  if (isError) return <ServerUnreachable onRetry={() => void refetch()} retrying={isFetching} />;

  return (
    <SessionContext value={session ?? null}>
      <RouterProvider router={router} context={{ session: session ?? null }} />
    </SessionContext>
  );
};

export const App = () => (
  <QueryClientProvider client={queryClient}>
    <Place />
    <ToastViewport />
  </QueryClientProvider>
);
