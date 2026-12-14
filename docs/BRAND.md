# Vyron brand guide

<p align="center"><img src="brand/logo-lockup.svg" alt="Vyron" width="320"></p>
<p align="center"><em>Recovery without boundaries.</em></p>

Chosen on 14 December 2026. It replaces the earlier name, DBRB, with its logo and its
indigo and violet theme.

## The name

**Vyron**, with one capital, in running text and in the lettering. Lowercase **`vyron`**
is used only in code: packages, database names and the command line. It is pronounced
*"VIE-ron"*.

The name does not describe the product, so **say what it does close to the first use**:
*"Vyron: database backup and restore"*. The logo tells the rest of the story.

## Taglines

| Use | Line |
|---|---|
| **Primary** | **Recovery without boundaries.** |
| What it is | *Database backup and restore, for any cloud or server.* |
| Hindi | *रिकवरी, बिना किसी सीमा के।* |

Do not promise on a public page what is not built yet. *"Every backup, proven."* has to
wait for automated restore checks.

## Voice

- **Calm, friendly, precise.** People read our words on a bad day.
- **Errors say what happened and what to do next**, with no jokes: *"We could not reach
  the database at 06:00. Your last good copy is from 03:00 and is safe."*
- **Status words are plain**: Done, Running, Failed.
- Legal, billing and compliance pages are strictly professional.

## Logo: the Acorn

<p align="center">
  <img src="brand/logo-mark.svg" alt="Vyron mark" width="96">&nbsp;&nbsp;&nbsp;
  <img src="brand/app-icon.svg" alt="Vyron app icon" width="96">
</p>

**An acorn is a tiny saved copy that can grow the whole tree back.** That is what a backup
is. Squirrels also store acorns for the day they are needed. The **V** cut into the nut is
the first letter of the name, and reads as a tick.

| Asset | File | Use |
|---|---|---|
| Mark, light backgrounds | [`brand/logo-mark.svg`](brand/logo-mark.svg) | Default |
| Mark, dark backgrounds | [`brand/logo-mark-dark.svg`](brand/logo-mark-dark.svg) | Default on dark |
| Mark, one colour | [`brand/logo-mark-mono.svg`](brand/logo-mark-mono.svg) | Print and stamps (`currentColor`) |
| App icon and favicon | [`brand/app-icon.svg`](brand/app-icon.svg) | Also `frontend/public/favicon.svg` |
| Lettering | [`brand/wordmark.svg`](brand/wordmark.svg) | "Vyron" on its own (`currentColor`) |
| Lockup, light backgrounds | [`brand/logo-lockup.svg`](brand/logo-lockup.svg) | Mark and lettering |
| Lockup, dark backgrounds | [`brand/logo-lockup-dark.svg`](brand/logo-lockup-dark.svg) | Mark and lettering |

In the web app the logo is drawn by
[`Logo.tsx`](../frontend/src/components/Logo.tsx) with the same shapes.

- **Clear space:** at least the height of the V on every side.
- **Smallest size:** 16 px for the mark, 80 px wide for the lockup.
- **Don't** rotate it, outline it, add effects, change its colours, or type the name in a
  font instead of using the lettering.

## Colour

**Green and beige set the scene. Purple means "act here" or "you chose this".** Main
buttons, links and selected options are purple; menus, bands and large areas are not.

| Name | Value | Use |
|---|---|---|
| Forest | `#1f4d3a` | Bands, the menu item you are on (light theme), the acorn |
| Deep forest | `#0d211a` | Page background, dark theme |
| Beige | `#f5efe3` | Page background, light theme; text on green |
| Cream | `#fffcf5` | Cards, light theme |
| Sand | `#e3d8c3` | Borders, light theme |
| Purple | `#6444b8` | Main buttons and links, light theme |
| Soft purple | `#b9a3f5` | Links and the menu item you are on, dark theme |
| Ink | `#16352a` | Text, light theme |

Every token is defined once, at the top of
[`app.css`](../frontend/src/styles/app.css). Emails repeat the few they need in
[`templates.ts`](../backend/src/mail/templates.ts).

- **A status always has an icon and a word**, never colour alone. This matters more than
  usual here, because green is also the brand's colour.
- **Background pattern:** tree rings, with one or two in purple: every ring is a moment
  that was kept, and the purple ones are those you go back to. They appear on the front
  and sign-in pages only. Working screens stay plain.

| Type | Font |
|---|---|
| Interface | Inter |
| Code and technical values | JetBrains Mono |

## Web address and handles (checked 12 December 2026)

| Asset | Status |
|---|---|
| `vyron.com`, `.dev`, `.app`, `.io`, `.in` | Registered by others |
| **`vyrondb.dev`** | Looked unregistered. **Used as the example address in these docs; not bought yet** |
| `vyrondb.com`, `.in`, `.app`, `.io` | Looked unregistered |
| GitHub `vyron` | Taken. `vyronhq` and `vyrondb` looked free |
| npm `vyron` | Looked free |

"Looked unregistered" comes from public registry lookups and must be confirmed at
checkout.

## Before public launch

- **Run a trademark search** for the name and the logo (classes 9 and 42) in India, the US
  and the EU, with a trademark agent. Vyron is also the Greek form of Byron, other small
  companies use it, and it is close to "Veyron". The logo has not been compared with
  registered marks.
- Buy the domain and reserve the handles.
