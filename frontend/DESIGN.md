# Fantasy Rankings design (frontend)

`frontend/src/theme.css` is the entry point and `frontend/src/theme/*.css` is the source of truth. `theme.css` holds only `@import`s; the files are one cascade in a fixed order (`base`, `shell`, `tools`, `ask`, `matchup`, `players`, `command-bar`, `trade`, `comparison`, `analytics`, `power`, `monitor-home`, `assistant`, `feed`, `draft`, `responsive`, `badges`, `cards`, `overrides`), so add a rule to the file for its view and put it in `overrides.css` only if it must win. Token values live in the `:root` block of `theme/base.css` and are guarded by `frontend/src/theme-contrast.test.ts`; this file records intent and does not repeat values that change.

## Theme

- Light and dark follow the device by default (`color-scheme: light dark`). The sun/moon button beside refresh cycles device, light, dark; a saved choice sets `data-theme` on `<html>`, which `base.css` maps to a single `color-scheme`, and a small script in `index.html` applies it before first paint (`frontend/src/theme-preference.ts`). Every color token in `:root` is written `light-dark(<light>, <dark>)`, so there is one token block and components never branch on theme. Amber fills (`--action`, `--accent`, `--winner-fill`) and `--on-accent` ink are the same in both themes; amber *text* (`--link`, `--winner`) and teal/warning text switch to darker values in light so they stay at 4.5:1 on white. The contrast test checks the light palette too. Colors that live outside CSS (chart strokes) use tokens such as `--chart-1`, never raw hex.
- Amber is the interactive color: `--action` (the same value as `--primary`, which the `components/ui` pieces read), `--link`, `--ring`, primary buttons and tab indicators. Dark ink (`--on-accent`) sits on amber fills.
- `--winner` is the amber highlight for the better side of a comparison or trade; `--warning` is a separate orange-red used only for cautions, so a caution never reads as an action. Outside injury badges a caution carries a line warning icon (never an emoji or a text glyph); injury badges are text and color only.
- "Mine" (roster rows, the user's team in charts) uses its own teal, `--roster-highlight`, never the action amber.
- Surfaces step `--background` → `--card` → `--secondary`. Structure comes from flat rows and hairline dividers rather than boxes and shadows.
- Soft/tough matchup quality uses `--stat-strength-soft` / `--stat-weakness-soft` tints (see `sos-soft` / `sos-tough`).

## Type

Fira Sans for UI, Fira Code for data. The `--type-*` tokens are the type scale for all screen CSS; Tailwind's `text-*` sizes exist only for `components/ui` and one-off layout. Tokens: `--type-caption` 12px, `--type-body` 14px, `--type-section` 17px, `--type-display` 22px (28px at min-width: 760px); player names `--player-name-size` 13px. Text boxes use `--type-input` (16px) so iOS doesn't zoom on focus. Numerals are tabular everywhere. Weights are written as numbers: 400, 500, 600, 700 or 800, the ones the font ships.

## Badges

Three jobs, three looks (`theme/badges.css`). One meaning per color.

- Every badge, tag and chip, in all three families below, is one height (`--badge-height`, 20px) so they line up side by side in a row.
- **Link badges** open something: amber outline pill, 44px tap area, no arrow or chevron. A matchup link shows only the matchup ("KC vs LV"), with green (`--stat-strength-*`) for easy or red (`--stat-weakness-*`) for tough; the quality is in the aria-label. A neutral matchup is the plain amber link.
- **Status badges** say what state something is in: filled, never tappable. Warnings are coral (`--warning`, `--warning-bg`) pills; injury badges carry no icon.
- **Descriptor tags** describe a player, team or slot: hairline outline, no chevron.
- Selected tabs are gray (`--segment-selected`) with normal text; amber is for links and your side's edge.
- No emoji anywhere in the app; icons are lucide line icons or drawn shapes.

## Shape and spacing

- Header tabs switch between different pages or views (Players: Rankings, Waivers, Comparison; Draft: Board, My team). An in-page control changes how the same view is shown or filtered: Matchup's Current / Optimized lineup, and the compact filters below.
- Compact filters (`SegmentedControl` with `compact-control`: 32px, content width, centered, `--radius-sm`) sit under the tabs for two-option choices such as Rankings horizon, Trade basis and Comparison window. Four or more options use a pill select.
- Text on tappable controls (buttons, selects, links, chip lists) uses `--type-control` (14px, same as tabs). The 12px `--type-caption` is for metadata, column heads and field labels, not for something you tap. The exception is link badges, which stay 12px so a long label such as "Game lines · Sun, Oct 26, 1:00 PM PDT" fits on a phone.
- `--radius` is 12px; `sm`/`md`/`xl` derive from it. Small tags, chips and skeleton lines use `--radius-xs` (4px); thin bars, ticks and marks use `--radius-2xs` (2px); pills use `--radius-pill`. Never write a bare pixel radius. Flat list rows, dividers and full-bleed frames use `0` on purpose.
- Spacing is in 4px steps, with 2, 6, 10, 14 and 18px half-steps for tight rows. No odd values, except a 1px hairline nudge. Touch targets default to 44px; tab tracks are 40px with 36px buttons, and toolbar pills and compact filters are 32px.
- Row heights: Matchup rows 72px (`--player-box-height`), Power rows 50px, Rankings / Waivers / Draft board rows 56px.
- The header row (week, All leagues, Ask, account, theme, refresh) must fit a 320px phone: icon buttons are 40px wide up to 420px, and below 390px the row drops "NFL 2026 · " and keeps "Week 10". Taps stay 44px tall. That row is full, so the search button (opens the command bar, the same as Cmd/Ctrl+K) sits beside the league picker: at the right edge on a phone, next to the picker on desktop.
- The league picker sits on the row under the header row, beside the search button, and is as wide as the league name needs, up to the room left on a phone (340px on desktop); only a name longer than that is cut with an ellipsis.
- A control drawn smaller than 44px keeps its look and grows only its tap area with an `::after` (the "All leagues" pill fills the 44px header row; a Projected next-game link fills its row).
- The ticker scrolls until its pause button (first in the strip) is pressed; the choice lasts for the browser session. Hover, focus and press on the items still hold it, and with reduced motion nothing scrolls and the button is hidden.
- Undo toasts stay 10 seconds (`UNDO_DURATION_MS`), and the timer holds while the toast is hovered or has keyboard focus.
- Numbers: market value and yardage are whole numbers everywhere (`lib/metric-display.ts`); fantasy points, per-game and rate stats keep two decimals. Power follows both: "This week" totals are projected points (two decimals), Season long and Dynasty are market value (whole).
- Times are shown in the reader's own time zone with a short zone name ("Sun, Oct 26, 1:00 PM PDT", `lib/format-time.ts`): kickoffs, older news stamps and sync notes. Never a fixed zone, never a bare clock time. Boxes sit 8px apart, never touching.
- On desktop the shell is the content width plus 32px gutters, so the ticker, header, tabs and views share one left and right edge.
- One primary layout breakpoint at 760px (`max-width: 759px` for its phone side). Three small exceptions: 420px and 389px fit the header row on narrow phones, and 1100px sets how many game tiles show at once.
- Motion: `--motion-fast` (120ms) for presses and exits, `--motion-base` (180ms) for anything that moves or opens, with `ease-out` or `--ease-standard`. Loops (ticker, shimmer, spinner) and the error shake keep their own timing.
- Layers: anything that sits over the page uses a `--z-*` token (listed lowest first in `base.css`). Stacking inside one component uses small literals, -1 to 5.
- On desktop, the page tabs, sub-tabs and every view share one content width (`--content-width`), so they end at the same right edge.

## Tools

- Each Tools view (Game lines, Team stats, Analytics) opens with one toolbar of pill controls (`SelectField`: caption and value inside one 32px control) that wraps on a phone. The sub-tab names the view, so the view's own heading is screen-reader only.
- Team stats opens on a line chart by week; the "Week-by-week table" button (or the chart) opens the usage grid (players by weeks): each player's season Share of the group total (count stats; snaps show snap % instead), then the weeks and Avg. Cells tint on one blue scale (`--chart-5`, capped so text stays readable): by snap % for snaps, otherwise by share of that week's group total, scaled to the largest share in the grid.
- Summary before detail: Game lines opens with the week's slate and the picked game's board, then a "Player props" section with its own filters (the one Tools view whose toolbar is not first). The props list prints each player's hit count against this week's line ("14/15" under the table's Hit head; "Over in 14 of 15" on the phone card, which has no head), and a "What the columns mean" note under the filters defines Line, Sleeper, Move, Odds, Books, Hit and History. A player's market value, its 30-day move and its value trend live on the player card; the move is printed with its period ("6.5% in 30 days").
- Team stats' chart carries a key under the plot naming the picked player's line and the thin gray lines (the rest of that team's group). Charts and tables sit on one `--card` surface panel each.

## Shared pieces

- Buttons: a labelled action (Save, Retry, Analyze trade, Load in calculator) is a `Button` from `components/ui/button.tsx`: `default` for the one main action, `outline` or `secondary` for the rest, `link` for a quiet one, `sm` in toolbars and headings. Use a raw `<button>` only when the thing tapped isn't a labelled action: a whole row or card, a tab, a chip, a badge, an icon in the header, or a name inside a row.
- Selects: `SelectField` from `components/ui/select.tsx` puts the caption inside the control (`pill` for toolbars, `form` inside a dialog's form); `Select` is the bare native select for the league picker and the saved-view list. Never write a raw `<select>`.
- Text boxes: `Input` for a form field. Search boxes are a bare input inside `.search-field`, which draws the frame, icon and clear button.

- Page summaries: Matchup, Power, Projected, Draft's My team (the draft grade) and Draft's Hindsight (lineup gains) open with one raised `Card` (hairline, `shadow-sm`). Other panels stay flat; only modals get real depth.
- Icons are lucide line icons from `components/glyphs.tsx` (close, back, chevron, plus, sort). Movement is the drawn `MoveTriangle` (rank, value, depth chart, ticker); never a typed ▲ ▼ × ← ›.
- States come from `components/state-blocks.tsx`: `LoadingBlock` (caption over shimmer rows), `EmptyState` (what is missing, then what to do) and `ListPagination` ("120 of 348 · Show 120 more").
- Starting the app shows one loading screen, `BootScreen` (`components/boot-screen.tsx`), from the first paint until the first data is in. A copy of its markup is in `index.html`; do not add a different loading screen for any startup stage. A first-ever build can run for a minute, so after five seconds of it the same screen adds a caption pinned to the bottom ("Building your leagues. The first load can take a minute."); the skeleton does not move.
- Data age and refresh (`shell/refresh-status.tsx`): the data's age sits under the week label ("Updated 3m ago"; below 390px just "3m ago") and ticks over on its own; it is also the refresh button's tooltip and description. While a refresh runs the button is `aria-busy` and `aria-disabled`, never `disabled`, so focus stays put. `RefreshStatus` is always in the header as a `role="status"` line: silent "Refreshing…" then "Updated 3:42 PM" for screen readers, and one visible `--warning` line when a refresh fails ("Couldn’t refresh. Showing data from 3:42 PM.", or the offline wording).
- The address names the screen. A plain address opens on All leagues (Monitor), so once Monitor is left Matchup is written as `tab=team`; with exactly one league the app skips Monitor at startup. Comparison's two picks are `c1` and `c2`.
- Eyebrow labels and column heads are sentence case, 12px, weight 600. The font ships 400, 500, 600, 700 and 800; use 600 for labels and 700 for values.
- Draft's My team has two forms. During a draft it is the editable list (Remove, Drafted elsewhere). Once the league's draft is complete the team is set: it becomes a read-only recap with the draft grade card above a Player / Draft day / Today table, graded on the school scale (A+ at 97%, A 93, A− 90, B+ 87 ... D 65, F below) from the percentage of its slot's value each player was worth. Kickers and defenses show —.
- Draft's Hindsight opens with a raised card of lineup gains in percent (lineup gap, swaps, your strategy) and the biggest swap. The card is a button: it opens a sheet with every strategy side by side, a table that scrolls sideways with the Your pick column pinned. The table under the card keeps the two columns for your strategy and the best one.
- Assistant sheets (`components/assistant-card.tsx`): the body scrolls while the title, any main action (`actions`, such as "Load in calculator") and "Ask a follow-up" stay pinned, so the action is never below the fold. A card's corner link and a list row's arrow use the drawn chevron; a back link uses the drawn back icon. Card labels are sentence case ("Assistant · Lineup"). When a sheet answers a question, the answer leads in body-weight text and the supporting numbers follow.
- A status badge (`.status-badge`) names a state such as a bye week, kickoff time or playoff status; injury and designation tags use the same class.
- Pull to refresh (touch screens, `lib/use-pull-to-refresh.ts`): dragging down from the top of the page slides a disc out from under the status bar; it turns amber (`--link`) once letting go will refresh, then spins while the refresh runs. It runs the header refresh button's action, which stays on every screen. The browser's own pull-to-reload is off for touch while the gesture is live (`html.has-pull-refresh`, `overscroll-behavior-y: none`); sign-in screens keep it. A pull never starts while scrolled down, inside a dialog or a scrolled panel, or while a refresh is already running.
- Book range (`components/range-bar.tsx`): a thin bar from the lowest to the highest sportsbook line, scored in the league's rules, with a tick at the projection. Every bar in one list shares a scale (`rangeDomain`); K, DST and players without props keep the plain number.
- Value move (`components/move-bar.tsx`): season-long values carry no "VALUE" caption. Under the number, a bar the same size as the book range shows the 30-day move: a tick where the value was, a bar growing right in `--positive` when it rose or left in `--negative` when it fell, full at ±50%. Rankings and the league team card's season roster use it; no 30-day history shows no bar.
- Start/sit box (`components/outcome-box.tsx`): a line from his worst week to his best, a box over the middle half of his weeks, a tick at the median. Comparison shows one per player on one scale, the higher median's box in `--winner-fill`; the player card's Season tab shows one under the weekly points chart, with the floor and ceiling at the ends.
- Schedule strip (`views/schedule-strip.tsx`): the player card's next four games, tinted with the same soft/tough tokens as the matchup tag (`--stat-strength-soft`, `--stat-weakness-soft`); a bye reads BYE. A one-line key under the strip names the tints it shows ("For a WR: Easier matchup, Tougher matchup").
- Glossary note (`components/glossary-note.tsx`, terms in `lib/glossary.ts`): a closed "What is SoS?" disclosure under the numbers it explains, for PROE, CPOE, EPA, FPA, SoS, All-play and FAAB. It is a native `<details>`, so it opens on a tap; never define a term in a hover-only `title`. Its summary is a 44px link-colored line in `--type-control`.
- Matchup numbers: the score card captions each team's two figures ("Score", "Proj"), and the Starters heading carries the key to the rows' single number ("Bold scored · grey projected").
- Matchup Advantage rows: your side `--roster-highlight`, theirs `--border`, the win-probability colors, never green or red. Tapping a row compares the two players (Comparison's `c1` and `c2` URL parameters); tapping a name opens that player's card.
- Advantage pairs by rank, not by the slot a player sits in: within each position your best player faces their best, your worst faces their worst (`rankStartersBySlot`), and FLEX holds the weakest of the players left over at its position. It sorts on the live-aware points, so a player whose game has finished moves by what he scored against everyone still projected. Current and Optimized keep the real slots.
- Power's stacked bars use one muted teal per position (`--position-shade-qb` darkest through `--position-shade-def`, reversed in dark mode), in even lightness steps and well below `--roster-highlight`'s saturation, so the bright teal still marks only your row. No color key: tapping a team opens its league team card. Rows are 36px with a mouse and 44px on touch screens.
- Waivers rows show Sleeper's 24-hour adds as a 40px bar scaled to the most-added player in the list (`--positive`), and a suggested FAAB bid ("$5–13") for the top graded adds. The bid comes from the chat assistant's waiver grading (`api/_lib/waiver-suggestions.ts`), saved by each refresh for the 15 highest-projected free agents per FAAB league.

- League team cards keep their summary above Players / Weekly tabs. Players contains position totals and the roster; Weekly performance shows regular-season points, all-play wins–losses–ties and competition rank against every other team. Actual and Projected rows are explicitly labeled. Missing source data stays unavailable rather than becoming a zero score.
- Every team list opens the same league team card: Power's bars, Projected's standings (season-long values) and roster badges. On Projected the team name is the button and its tap target stretches across the row.
- Projected's standings table has column heads (#, Team, Record, Odds, Points) on the rows' own grid. "Vs. today" in the summary card, and the triangle beside a team name, is the number of places between the projected finish and the current standings.
- One name per thing: the tab, document title and headings say "Projected" / "Projected standings" (the "Playoff cut" divider keeps its name), "Waivers" (not "waiver wire") and "Season long" (not "rest-of-season"). Monitor's bench badge reads "3.4 pts on bench".
- Chart popups go full screen on a phone and the plot grows into the spare height (never shorter than `min(55dvh, 420px)`), so the zoom control, plot, player picker and key fill the screen with no gap below.

## Rules

- Enforced by the token-hygiene tests in `src/theme-contrast.test.ts`: no color literals in `theme/*.css` outside `:root`; no undefined or unused `:root` tokens; no odd spacing; no literal radius, font size, page layer or motion timing; no raw `<select>`.
- Matchup quality (soft or tough) is carried by color alone, with no arrow; the soft/tough wording stays in the aria-label. Elsewhere, don't encode meaning in hue alone: pair color with a glyph or label. Prop history bars pair it with shape (an over is a solid bar above the line, an under a hollow bar below it) and a readout of the picked week under the bars.
- A hover `title` is never the only place something is explained: it does not exist on a touch screen. Put the words in the view, or in screen-reader text when the view already shows them another way.
- A box that scrolls sideways or on its own (wide tables, the heatmap) is a labelled region with `tabIndex={0}`, so it can be scrolled from the keyboard. A row that opens something and also holds a second control is a `div` with an opener button laid over it, never a button inside a button.

## History

`docs/DESIGN.md` documents the legacy Hatch app. It does not describe this frontend.
