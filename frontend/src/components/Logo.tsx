/**
 * The Vyron logo, drawn inline so it follows the theme (the --logo-* colours in
 * app.css) and needs no image requests. The shapes are those of docs/brand; see
 * docs/BRAND.md.
 */

/** The Acorn. Decorative when it stands next to the name, which is read out instead. */
export const LogoMark = ({ size = 32, label }: { size?: number; label?: string }) => (
  <svg
    className="logo-mark"
    width={size}
    height={size}
    viewBox="0 0 128 128"
    {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
  >
    <path className="logo-stem" d="M64 24C64 16 67 11 74 7" />
    <path
      className="logo-cap"
      d="M16 52C16 31 38 20 64 20C90 20 112 31 112 52C112 58 108 61 102 61H26C20 61 16 58 16 52Z"
    />
    <path className="logo-nut" d="M25 69H103C103 95 84 112 64 123C44 112 25 95 25 69Z" />
    <path className="logo-v" d="M46 79L64 104L82 79" />
  </svg>
);

/** The "Vyron" lettering. Takes its colour from the surrounding text. */
const Wordmark = ({ height }: { height: number }) => (
  <svg height={height} viewBox="0 20 285 108" role="img" aria-label="Vyron" className="logo-word">
    <path d="M9 30L35 98L61 30" />
    <path d="M75 51L95 96M115 51L91 109Q86 121 73 120" />
    <path d="M136 98V51M136 73Q137 52 158 51" />
    <circle cx="191" cy="74.5" r="23.5" />
    <path d="M237 98V51M237 72C237 44 276 44 276 72V98" />
  </svg>
);

/** Mark and lettering, as used in the sidebar and on the sign-in pages. */
export const BrandLockup = ({ size = 34 }: { size?: number }) => (
  <span className="brand-lockup">
    <LogoMark size={size} />
    <Wordmark height={size * 0.84} />
  </span>
);
