import {
  WORKSPACE_SLUG_MAX,
  WORKSPACE_SLUG_MIN,
  workspaceSlugProblem,
  workspaceUrl,
  type WorkspaceSlugProblem,
} from "@vyron/shared";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { addressSuffix, goTo, usePlace } from "../../app/place";
import { Icon } from "../../components/Icon";
import { BrandLockup } from "../../components/Logo";
import { Button, Field } from "../../components/ui";
import { AuthLayout } from "./AuthLayout";

/** Typing "Acme Corp" gives "acme-corp": what an address can actually contain. */
const asAddress = (typed: string): string =>
  typed
    .toLowerCase()
    .replace(/[\s_.]+/g, "-")
    .replace(/[^a-z0-9-]/g, "");

/**
 * The installation's front page. It belongs to no workspace: it asks which one
 * the visitor wants and sends them to that workspace's own address, where they
 * sign in, or create the workspace if the address is still free.
 */
export const FrontDoorPage = () => {
  const { t } = useTranslation();
  const { site } = usePlace();
  const [address, setAddress] = useState("");
  const [problem, setProblem] = useState<WorkspaceSlugProblem | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    document.title = `${t("auth.door.title")} · Vyron`;
  }, [t]);

  // Coming back with the browser's Back button shows this page as it was left.
  useEffect(() => {
    const arrived = () => setLeaving(false);
    window.addEventListener("pageshow", arrived);
    return () => window.removeEventListener("pageshow", arrived);
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = workspaceSlugProblem(address);
    setProblem(found);
    if (found) return;
    setLeaving(true);
    goTo(workspaceUrl(site.baseUrl, address));
  };

  return (
    <AuthLayout>
      <form className="login-card" onSubmit={submit} noValidate>
        <div className="brand">
          <BrandLockup />
        </div>
        <h1>{t("auth.door.title")}</h1>
        <p className="muted lead">{t("auth.door.subtitle")}</p>

        <div className="stack">
          <Field
            label={t("auth.door.address")}
            hint={t(site.signupOpen ? "auth.door.hintOpen" : "auth.door.hintClosed")}
            error={
              problem
                ? t(`auth.address.${problem}`, { min: WORKSPACE_SLUG_MIN, max: WORKSPACE_SLUG_MAX })
                : undefined
            }
          >
            {(field) => (
              <div className="input-affix">
                <input
                  {...field}
                  className="input mono"
                  autoFocus
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="acme"
                  maxLength={WORKSPACE_SLUG_MAX}
                  value={address}
                  onChange={(e) => {
                    setAddress(asAddress(e.target.value));
                    setProblem(null);
                  }}
                />
                <span className="affix mono">{addressSuffix(site)}</span>
              </div>
            )}
          </Field>

          <Button type="submit" variant="primary" block loading={leaving} className="tall">
            {t("auth.door.continue")} <Icon name="chevronRight" />
          </Button>
        </div>
      </form>
    </AuthLayout>
  );
};
