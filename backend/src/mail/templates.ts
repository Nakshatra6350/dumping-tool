import type { Mail } from "./mailer";

/** Email content, in the recipient's language. English is the fallback. */
type Content = Omit<Mail, "to">;

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

/**
 * The shared Vyron email frame: a forest green band with the name, heading, body
 * paragraphs, one button. The name is text because many mail programs block images
 * and drop SVG.
 */
const layout = (options: {
  heading: string;
  paragraphs: string[];
  button: { label: string; url: string };
  footer: string;
}) => `<!doctype html>
<html><body style="margin:0;background:#f5efe3;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#16352a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fffcf5;border-radius:14px;overflow:hidden;border:1px solid #e3d8c3">
<tr><td style="background:#1f4d3a;padding:18px 28px;font-size:20px;font-weight:700;color:#f5efe3">Vyron</td></tr>
<tr><td style="padding:26px 28px 4px">
<h1 style="margin:0;font-size:21px;line-height:1.3">${escapeHtml(options.heading)}</h1>
</td></tr>
<tr><td style="padding:10px 28px 4px;font-size:14.5px;line-height:1.6;color:#4c5e53">
${options.paragraphs.map((p) => `<p style="margin:10px 0">${escapeHtml(p)}</p>`).join("")}
</td></tr>
<tr><td style="padding:14px 28px 28px">
<a href="${escapeHtml(options.button.url)}" style="display:inline-block;background:#6444b8;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:9px;font-weight:600;font-size:14px">${escapeHtml(options.button.label)}</a>
</td></tr></table>
<p style="font-size:12px;color:#4c5e53;margin-top:16px">${escapeHtml(options.footer)}</p>
</td></tr></table></body></html>`;

const WELCOME = {
  en: {
    subject: (workspace: string) => `Welcome to Vyron: ${workspace} is ready`,
    heading: (name: string) => `Welcome, ${name}`,
    paragraphs: (workspace: string) => [
      `Your workspace "${workspace}" is ready. It has its own private database, separate from every other workspace.`,
      "Next, choose where your backups should be stored: on our servers, or in your own S3 bucket.",
    ],
    button: "Open your workspace",
    footer: "Vyron: recovery without boundaries.",
  },
  hi: {
    subject: (workspace: string) => `Vyron में आपका स्वागत है: ${workspace} तैयार है`,
    heading: (name: string) => `स्वागत है, ${name}`,
    paragraphs: (workspace: string) => [
      `आपका वर्कस्पेस "${workspace}" तैयार है। इसका अपना निजी डेटाबेस है, जो बाकी सभी वर्कस्पेस से अलग है।`,
      "अब चुनें कि आपके बैकअप कहाँ रखे जाएँ: हमारे सर्वर पर, या आपके अपने S3 बकेट में।",
    ],
    button: "अपना वर्कस्पेस खोलें",
    footer: "Vyron: रिकवरी, बिना किसी सीमा के।",
  },
} as const;

export const welcomeEmail = (
  locale: string,
  /** `workspaceUrl` is the workspace's own address, e.g. https://acme.vyrondb.dev. */
  data: { name: string; workspace: string; workspaceUrl: string },
): Content => {
  const t = locale === "hi" ? WELCOME.hi : WELCOME.en;
  const paragraphs = t.paragraphs(data.workspace);
  const url = `${data.workspaceUrl}/settings/storage`;
  return {
    subject: t.subject(data.workspace),
    text: [t.heading(data.name), "", ...paragraphs, "", `${t.button}: ${url}`, "", t.footer].join("\n"),
    html: layout({
      heading: t.heading(data.name),
      paragraphs,
      button: { label: t.button, url },
      footer: t.footer,
    }),
  };
};
