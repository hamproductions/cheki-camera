# Cheki Camera design system

A dark photo app. The print is the brightest thing on screen and the chrome stays neutral.

Tokens live in [public/tokens.css](public/tokens.css). Components live in [public/styles.css](public/styles.css). No UI library.

## Tokens

### Colour

| Token | Value | Use | Contrast |
|---|---|---|---|
| `--color-bg` | `#0b0b0d` | screen background | |
| `--color-surface` | `#17171a` | tab bar, sheet, list, action bar | |
| `--color-surface-2` | `#242429` | tonal button, segmented track, notice | |
| `--color-surface-3` | `#34343b` | secondary segment fill, progress track | |
| `--color-outline` | `#45454e` | segment dividers, empty thumbnail border | |
| `--color-text` | `#f4f4f6` | text, icons, every selected state | 17.9:1 on bg |
| `--color-text-muted` | `#aaaab4` | hints, labels, unselected segments, switch outline | 6.7:1 or better |
| `--color-accent` | `#6ab7ff` | shutter, the commit button (Save, Save photo, Save photos, Done) and picked print outlines | |
| `--color-on-accent` | `#04131f` | content on accent | 8.8:1 |
| `--color-danger` | `#ff6b5e` | Delete, failed badge | 5.5:1 or better |
| `--color-on-danger` | `#200604` | content on danger fill | 6.9:1 |
| `--color-scrim` | black 64% | behind sheets; backing and edge fades for controls over the viewfinder | white on it is 6:1 or better over a white preview |

Selection is a `--color-text` fill or ring, never a surface step alone. The one exception is a picked print outline on a photo, which uses the accent plus a check badge so it reads on any picture.

### Scale

- Spacing: `--space-1` to `--space-6` = 4, 8, 12, 16, 24, 32.
- Type: system stack with Japanese fallbacks. `--text-xs` 13, `--text-sm` 15, `--text-md` 17, `--text-lg` 20, `--text-xl` 28.
- Radius: `--radius-sm` 8 (thumbnails, segment pill), `--radius-md` 12 (buttons, lists, sheets), `--radius-full` (shutter, icon buttons, switch).
- `--touch` 44px minimum for every target. `--bar` 56px app bar. `--icon` 24px.
- Safe areas: `--safe-top/right/bottom/left` wrap `env(safe-area-inset-*)`. The app bar, tab bar, action bar, editor panel and sheet add them.
- No drop shadows, glow or blur. The only gradients are the scrim fades behind camera controls. Motion is a 120ms press response, off under `prefers-reduced-motion`.

## Components

| Component | Class | Rules |
|---|---|---|
| Top app bar | `.appbar`, `.appbar-start`, `.appbar-title`, `.appbar-end` | Back chevron or Cancel left, centred title, at most two actions right (Gallery: Select and the Settings gear). |
| Camera state | `#camera-off.empty` | The camera starts when the page is shown. When it is off or blocked, say why and offer "Turn on camera". The shutter only takes photos and is disabled until the preview is live. |
| Camera overlay | `.camera-bar`, `.camera-hud`, `.camera-controls` | The viewfinder fills the viewport behind the safe areas and keeps the whole frame (`object-fit: contain`). Top: flash and switch camera, each only when the camera has it and always in the same place, and the Settings gear. Bottom: the print type, then last shot, shutter, Import. The outline while aiming and turning the camera off are switches in Settings. In landscape both become side rails. Every control has its own scrim backing. |
| Bottom tab bar | `.tabbar`, `.tab` | Camera and Gallery, icon plus label. Shown on Gallery only; Camera is full screen and reaches Gallery through the last-shot thumbnail. Current tab: filled pill behind the icon only, label in text colour, `aria-current="page"`. |
| Filled button | `.btn.btn-primary` | One per screen, the commit action. Add `.btn-danger` for the destructive confirm. |
| Tonal button | `.btn.btn-tonal` | Secondary actions. |
| Text button | `.btn.btn-text` | Cancel, Close, Select, Undo. Never underlined. |
| Icon button | `.btn.btn-icon` | 44px, needs `aria-label`. `.btn-toggle` adds an `aria-pressed` fill and an on/off icon pair. |
| Choice button | `.btn.choice` | A choice that is rarely changed: one pill that names it ("Print type: Auto") and opens a sheet with the options, which closes with the choice. Camera and Crop. |
| What a page shows | | Only what is needed there at that moment. The rest is one named tap away: More on the photo page holds Enhance, Signature, Revert changes and Delete. The arrows beside the filmstrip are for mouse and low windows, touch swipes. One photo has no filmstrip. Auto fit appears once the corners were moved, Next print only where prints can't be tapped. |
| Toolbar | `.toolbar`, `.tool` | Editor tools only: icon over a one-line label, equal columns. Labels must fit at 320px in English and Japanese. Hide a tool that cannot apply or has nothing to do right now; it keeps its place. |
| Segmented control | `.segmented` | 4px inset track, no gap, equal segments with 8px side padding, 1px divider between unselected neighbours, selected pill radius = track radius minus inset. `aria-pressed` marks the choice. `fitSegments()` measures labels: `.segmented-tight` drops to 13px, then `.segmented-loose` sizes segments to their text. |
| Secondary segmented | `.segmented.segmented-secondary` | A dependent choice (Size under Print type, Effect under Tool): darker track, ringed selection. |
| Field | `.field`, `.field-label` | 64px muted label plus a control. Use whenever two segmented controls share a panel. Under 360px the label sits above (hidden visually in Censor to save height). |
| Emoji picker | `.emoji-picker`, `.emoji-input`, `.emoji-choice` | Censor, Emoji effect only (replaces the Strength row): a 64px text field that takes any one emoji, then a horizontally scrolling row of 44px emoji buttons, last used first (max 8) followed by the default set. `aria-pressed` marks the choice. The last effect and emoji are remembered and open the next censor. |
| Switch | `.switch[role="switch"]` | On/off settings with `aria-checked`. Outlined track when off. |
| List | `.list-title`, `.list`, `.row`, `.row-label`, `.row-value`, `.row-check` | Settings, sheet menus, switch rows. A row shows a label plus a value, check, chevron or switch. |
| Slider row | `.slider-row` | Same 64px label column as `.field`. |
| Progress | `.progress` | Always determinate with words, one indicator per photo. Viewer: the card over the dimmed original (stage name or model download in MB) is the only bar; the top line shows just "Processing 2 of 3" when more than one photo is queued. Camera and Gallery have no card, so their banner carries stage and bar. Save is disabled while the open photo processes, and the card says why. No bare spinners. |
| No layout shift | `.stage-overlay`, `.stage-banner`, `.status-reserved`, `.invisible` | Loading and status never move controls. Progress, errors, hints, Undo and Extract buttons float over the image stage; the busy image is dimmed and the area gets `aria-busy`. A status line that stays in a panel has a fixed two-line height. A control that does not apply keeps its place (`.invisible`). |
| Skipped step | `#skipped` | An optional model was unavailable: the photo is saved and a notice names the skipped step, with Retry and Dismiss. The viewer keeps a strip below the print for it and for Undo, so neither covers the print. |
| Private window | `#private-banner` | Shown over the gallery while a browser keeps photos only until it is closed: one sentence and "Save all". The same sentence appears once as a toast after the first photo. |
| Crop check | `#crop-check`, `.photo-notice` | The crop reached outside the photo and its edges were filled. Viewer: a notice in the strip below the print with "Check crop". Gallery tile: the same action in a 44px strip under the print, inside the tile. Crop → Done clears it for that crop. A skipped-step notice shows first. |
| History while a notice shows | `#history-menu`, `#history-sheet` | The notice takes the strip, so Undo moves to an Undo button beside Back that opens a sheet with Undo and Revert. Without a notice Undo stays in the strip and Revert is in More. |
| Censor review | `#hero-review`, `.photo[data-review]` | The crop changed under a censor: placeholder with "Review censor" in the viewer, icon and badge on thumbnails. The uncensored picture is never shown there. |
| Compare | `attachCompare()` | Before/after of the same crop. Icon toggle in the viewer, Enhance, Signature and Censor bars: hold shows Before, tap toggles, hold `\\` on a keyboard, long-press the image where nothing is being edited. A "Before" / "After" tag names the state. Before is mounted in the same frame as After, so size, tilt, zoom and pan match. Before means the un-enhanced crop in the viewer and Enhance, and the same crop without that edit in Signature and Censor. The uncropped photo is only in Crop and the Original download. |
| Pickable prints | `.print` via `createPrintOutlines()` | When several prints are detected, each is a tappable outline in Crop and on the live camera. Picked: accent outline, tint, check badge. Actions: "Use selected (N)" and "Extract all (N)". In Bromide mode, and in Auto when the item type is Bromide, the live outlines come from the Bromide model. |
| Error states | `.notice`, `.empty.broken`, `#gallery-error`, `.banner` | Name the cause and the next action. Unopenable photo: placeholder with Delete. Storage cannot open: persistent screen with Try again. Shot that could not be saved: banner with Retry and Download. Anything unexpected: toast. |
| Inline status | `.status` | One muted line; collapses when empty. |
| Notice | `.notice` | Error on the photo: cause, then Try again / Set corners. |
| Toast | `.toast[popover]` | Result messages, above sheets. Save says "Saving…" when it takes longer than 0.4 s, then "Saved.". |
| Save many | `#many-sheet`, `#saving-banner`, `.photo-saved` | One tap on Save photos starts at once; the sheet shows "12 of 20 saved" with a bar and what was left out. iPhone and iPad get the share sheet in groups of up to 30, everything else a row of downloads. Closed or cut off, it leaves a banner in the gallery with Continue. Saved, unchanged prints carry a small check at the top left and are passed over next time. |
| Empty state | `.empty` | Icon, why it is empty, the one action that fills it. |
| Text page | `.license-text` | Licenses, reached from Settings → About. |
| Bottom sheet | `dialog.sheet` | Save, Other formats, Print type, More, delete confirmation. Closes with Close, backdrop, Escape or browser Back. The delete confirmation opens with Cancel focused. |
| Zoom surface | `.zoom` via `attachZoom()` | Every inspectable image. No zoom buttons. |
| Zoom readout | `.pill.pill-zoom` | Camera only. Shows the factor and which zoom is active: "camera zoom" or "digital zoom". |
| Photo | `.photo` in `.photo-grid` or `.filmstrip` | Whole print, `object-fit: contain`. |

## Navigation

Crop and Enhance edit a draft held in memory: only Done writes it, one Done is one Undo step, and Cancel or a reload returns to the last committed state.

Camera and Gallery are the two root screens. Settings (from the gear on either), viewer, editors, sheets and selection mode are pushed on one stack in [src/ui/nav.ts](src/ui/nav.ts) backed by `history`. Browser Back, Escape, Back and Cancel all pop it. Cancel discards the editor's changes; Done keeps them.

The gallery lists oldest first. It opens at the newest photo when one was added since the last visit, and otherwise keeps its scroll position. Closing the viewer scrolls to the photo last shown and focuses it.

## Gestures

- Pinch, double-tap and double-click zoom and reset. `+`, `-`, `0` and arrow keys work when the surface has focus.
- Wheel zooms on editors. On viewing surfaces at fit scale the wheel scrolls; Ctrl-wheel (trackpad pinch) zooms.
- On editors one finger draws or drags; two fingers zoom and pan, and the started stroke is reverted.
- In the viewer a quick horizontal swipe at fit scale changes photo; slower movement moves the reflection light. A pinch on the filmstrip zooms the photo.
- Camera: zoom text and chips change only after the camera reports the new value; if it doesn't within 1 s, the preview zooms digitally and says "digital".
- Camera: a tap shows the ring (`.focus-ring`) and claims nothing; focus stays continuous. No focus points are sent: on a Pixel 3a XL (Chrome 158) a `pointsOfInterest` request never answered and stills stopped working. Cameras with at least 2× zoom get 1× / 2× chips (`.zoom-chips`).
- Camera: pinch on the preview zooms, double-tap returns to 1×. It uses the track's `zoom` constraint when the camera offers one. Otherwise the preview is scaled and the shot is cropped to the visible area.
- Gallery: pinch or Ctrl-wheel changes the column count (2 to 5, up to 8 from 700px wide). The choice is saved on the device.

## Icons

Material Symbols Rounded from [google/material-design-icons](https://github.com/google/material-design-icons) (`symbols/web/<name>/materialsymbolsrounded/<name>_24px.svg`, fetched 2026-12-11, upstream master `10ecc147`). Default axes: weight 400, fill 0, grade 0, optical size 24. Apache License 2.0, copy in [public/material-symbols-LICENSE.txt](public/material-symbols-LICENSE.txt).

Paths are inlined as `<symbol>` elements in `public/index.html`, drawn at 24px in `currentColor`, so nothing is fetched at runtime. Labels under icons appear only in the tab bar and editor toolbars.

| Symbol id | Glyph | Symbol id | Glyph |
|---|---|---|---|
| back | arrow_back | enhance | tune |
| previous | chevron_left | signature | draw |
| next | chevron_right | censor | blur_on |
| check | check | trash | delete |
| flash-on / flash-off | flash_on / flash_off | save | download |
| more | more_horiz | undo | undo |
| switch | cameraswitch | rotate | rotate_90_degrees_cw |
| down | keyboard_arrow_down | corners | crop_free |
| camera | photo_camera | other | filter_none |
| prints | photo_library | photo | image |
| settings | settings | find | search |
| crop | crop | face | face |
| import | add_photo_alternate | clear | layers_clear |
| remove | do_not_disturb_on | compare | compare |

The flash glyph is the platform camera convention for torch state, and it is the only lightning mark in the app.
