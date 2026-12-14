import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "../../components/Icon";
import { BrandLockup } from "../../components/Logo";
import { LanguageSwitch, ThemeToggle } from "../shell/controls";

const POINTS: Array<{ icon: IconName; title: string; text: string }> = [
  { icon: "database", title: "auth.points.isolationTitle", text: "auth.points.isolationText" },
  { icon: "cloud", title: "auth.points.storageTitle", text: "auth.points.storageText" },
  { icon: "shield", title: "auth.points.auditTitle", text: "auth.points.auditText" },
];

/** Tree rings: every ring is a moment that was kept, and the purple ones are those you go back to. */
const RING_COUNT = 20;
const PICKED_RINGS = new Set([2, 4]);
const TreeRings = () => (
  <svg className="tree-rings" viewBox="0 0 700 900" preserveAspectRatio="xMidYMid slice">
    {Array.from({ length: RING_COUNT }, (_, i) => {
      const radius = 30 + i * 40;
      return (
        <ellipse
          key={i}
          className={PICKED_RINGS.has(i) ? "picked" : undefined}
          cx={630 + i * 2}
          cy={190 - i * 2}
          rx={radius * 1.07}
          ry={radius * 0.95}
          transform={`rotate(${i * 5} 630 190)`}
        />
      );
    })}
  </svg>
);

/** The two-panel frame shared by the sign-in and sign-up pages. */
export const AuthLayout = ({ children }: { children: ReactNode }) => {
  const { t } = useTranslation();
  return (
    <div className="login">
      {/* Forest green in both themes, so everything in it uses the dark theme's colours. */}
      <section className="login-hero" data-theme="dark" aria-hidden="true">
        <TreeRings />

        <div className="hero-content">
          <BrandLockup size={46} />
        </div>

        <div className="hero-content">
          <h2 className="hero-title">
            {t("auth.heroTitle")} <span className="hero-accent">{t("auth.heroTitleAccent")}</span>
          </h2>
          <p className="muted hero-text">{t("auth.heroText")}</p>
          <ul className="hero-points">
            {POINTS.map((point, i) => (
              <li key={point.title} style={{ "--i": i } as CSSProperties}>
                <span className="icon-bubble">
                  <Icon name={point.icon} />
                </span>
                <div>
                  <strong>{t(point.title)}</strong>
                  {t(point.text)}
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div className="terminal">
          <div className="dots">
            <span />
            <span />
            <span />
          </div>
          <div className="line" style={{ "--i": 0 } as CSSProperties}>
            <span className="dim">$</span> {t("auth.terminal.command")}
          </div>
          <div className="line" style={{ "--i": 1 } as CSSProperties}>
            <span className="ok">✔</span> {t("auth.terminal.stored")} <span className="dim">(18.4 MB)</span>
          </div>
          <div className="line" style={{ "--i": 2 } as CSSProperties}>
            <span className="ok">✔</span> {t("auth.terminal.verified")}
          </div>
          <div className="line caret" style={{ "--i": 3 } as CSSProperties}>
            <span className="dim">{t("auth.terminal.next")}</span>
          </div>
        </div>
      </section>

      <section className="login-panel">
        <div className="auth-controls">
          <LanguageSwitch />
          <ThemeToggle />
        </div>
        {children}
      </section>
    </div>
  );
};
