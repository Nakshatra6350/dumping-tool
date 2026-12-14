import { Link, type ErrorComponentProps } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { FrontPageLink, usePlace, workspaceAddress } from "../../app/place";
import { Button, EmptyState } from "../../components/ui";

/** Replaces a page that failed to render, so the rest of the app stays usable. */
export const RouteError = ({ error, reset }: ErrorComponentProps) => {
  const { t } = useTranslation();
  return (
    <div className="state-screen" role="alert">
      <EmptyState icon="alert" title={t("errors.crashTitle")} text={t("errors.crashText")}>
        {import.meta.env.DEV && (
          <pre className="state-detail">{error instanceof Error ? error.message : String(error)}</pre>
        )}
        <div className="row">
          <Button variant="primary" icon="refresh" onClick={reset}>
            {t("common.retry")}
          </Button>
          {/* A full page load, not a client-side jump: whatever broke is thrown away. */}
          <a className="btn" href="/">
            {t("errors.backHome")}
          </a>
        </div>
      </EmptyState>
    </div>
  );
};

/** Shown for an address that leads nowhere. */
export const NotFound = () => {
  const { t } = useTranslation();

  useEffect(() => {
    document.title = `${t("errors.notFoundTitle")} · Vyron`;
  }, [t]);

  return (
    <div className="state-screen full">
      <EmptyState icon="globe" title={t("errors.notFoundTitle")} text={t("errors.notFoundText")}>
        <Link to="/" className="btn primary">
          {t("errors.backHome")}
        </Link>
      </EmptyState>
    </div>
  );
};

/**
 * Shown everywhere while the installation has no owner. The server creates the
 * owner at start-up from its settings, so there is nothing a visitor can do here
 * except look again once whoever runs the server has set it up.
 */
export const NotSetUp = ({ onRetry, retrying }: { onRetry: () => void; retrying: boolean }) => {
  const { t } = useTranslation();

  useEffect(() => {
    document.title = `${t("setup.title")} · Vyron`;
  }, [t]);

  return (
    <div className="state-screen full" role="status">
      <EmptyState icon="settings" title={t("setup.title")} text={t("setup.text")}>
        <Button variant="primary" icon="refresh" loading={retrying} onClick={onRetry}>
          {t("common.retry")}
        </Button>
      </EmptyState>
    </div>
  );
};

/** Shown on a workspace address where there is no workspace, when none can be created either. */
export const NoWorkspace = () => {
  const { t } = useTranslation();
  const { site, slug } = usePlace();

  useEffect(() => {
    document.title = `${t("workspace.missingTitle")} · Vyron`;
  }, [t]);

  return (
    <div className="state-screen full">
      <EmptyState
        icon="building"
        title={t("workspace.missingTitle")}
        text={t("workspace.missingText", { address: workspaceAddress(site, slug ?? "") })}
      >
        <FrontPageLink className="btn primary">{t("workspace.otherAddress")}</FrontPageLink>
      </EmptyState>
    </div>
  );
};

/** Shown while a workspace's database is still being created, which normally takes a moment. */
export const WorkspaceSettingUp = ({ onRetry, retrying }: { onRetry: () => void; retrying: boolean }) => {
  const { t } = useTranslation();
  const { site, slug } = usePlace();
  return (
    <div className="state-screen full" role="status">
      <EmptyState
        icon="database"
        title={t("workspace.settingUpTitle")}
        text={t("workspace.settingUpText", { address: workspaceAddress(site, slug ?? "") })}
      >
        <div className="row">
          <Button variant="primary" icon="refresh" loading={retrying} onClick={onRetry}>
            {t("common.retry")}
          </Button>
          <FrontPageLink className="btn">{t("workspace.otherAddress")}</FrontPageLink>
        </div>
      </EmptyState>
    </div>
  );
};

/** Shown when the app cannot find out who is signed in because the server did not answer. */
export const ServerUnreachable = ({ onRetry, retrying }: { onRetry: () => void; retrying: boolean }) => {
  const { t } = useTranslation();
  return (
    <div className="state-screen full" role="alert">
      <EmptyState icon="cloud" title={t("errors.unreachableTitle")} text={t("errors.network_error")}>
        <Button variant="primary" icon="refresh" loading={retrying} onClick={onRetry}>
          {t("common.retry")}
        </Button>
      </EmptyState>
    </div>
  );
};
