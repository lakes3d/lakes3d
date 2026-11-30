# Design: Slate

The look of Lakes 3D. Source of truth for values: `app/src/app.css`.

## Idea

The map is the product. Controls are a few solid near-black panels with crisp, barely rounded corners and one lime accent. No frosted glass, no pill shapes, no system font: it should not look like an iPhone app.

## Colour

| Token | Value | Use |
|---|---|---|
| `--slate` | `#161a19` | panels |
| `--slate-2` | `#222826` | raised controls inside a panel |
| `--line` | `#2f3633` | dividers |
| `--ink` | `#f1f3ee` | text |
| `--dim` | `#aab2ad` | secondary text, idle icons |
| `--lime` | `#c6f04f` | the one accent: what is on, the main action, saved |
| `--warn` | `#ff6b4a` | destructive confirm only |

Steepness (route line and profile): gentle `#c6f04f`, moderate `#f2cf4a`, steep `#ff9a3d`, very steep `#ff5a4a`, extreme `#e86bff`. The route always has a dark casing so it is the brightest ink on the map. Off-path straight sections are dashed.

## Type

Bricolage Grotesque (variable, bundled for offline use). Numbers are tabular. Big route numbers 32px/800; sheet titles 26px/800; body 14 to 17px; small labels 12 to 13px/600.

## Shape

Panels 6px radius, controls 4px, sheets 10px on the top corners. Square status dot. Icons are our own: 22px, 1.9 stroke, square caps, mitred joins (a fell for 3D, a folded map for photo view, a north arrow).

## Layout

- Top-left: the menu button (three bars), then the offline status. While planning the status becomes a one-line hint.
- Right: view rail (3D, photo, north arrow only when the map is turned).
- Bottom: one strip. Idle: "Plan a route" plus saved routes. Planning: live distance, ascent, time; undo, follow paths, start again, Done. Viewing: the same strip opens into route details.
- Only one panel is open at a time. Sheets (routes, menu) rise from the bottom.
- Tap the map for the grid reference and height at that spot.
- From 720px wide, panels sit in the bottom-left corner at 400px.

## Rules

- Touch targets 44px or more.
- Nothing decorative on the map. Every panel earns its place.
- State is shown by fill (lime) and position, not by extra labels.
- Motion: sheets slide with an ease-out; nothing bounces. Respect reduced motion.
- Copy: plain words a walker uses. Errors say what happened and what to do.
