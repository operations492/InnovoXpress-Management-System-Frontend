# CLAUDE.md — Innovo Xpress dispatcher console

> **The root `.claude/CLAUDE.md` is authoritative for the domain, the lifecycle and the backend.**
> This file covers only what is specific to this frontend. Read the root file first.
>
> For anything server-side, `backend/README.md` is the complete guide.

---

## 1. What this is

The operator-facing web console. Vite · React 19 · TypeScript · Tailwind v4 · shadcn/Radix ·
TanStack Query · React Hook Form + Zod · React Router 7 · Leaflet · `@supabase/supabase-js`.

Tests are Vitest + Testing Library on jsdom, over 1,200 in 98 files. Run them rather than trusting
that number — it moves as features land.

---

## 2. Authentication

Supabase Auth issues tokens; this app never mints one and the API only verifies.

- **`src/lib/supabase.ts`** — the browser client. `persistSession` + `autoRefreshToken`.
- **`src/state/AuthProvider.tsx`** — renders `LoginPage` **instead of its children** when signed out, so
  no store ever mounts without a session. It sits above every store in `app/providers.tsx` for exactly
  that reason: `TasksProvider` queries on mount.
- **`/login` is a render state, not a route.** `App.tsx` ends with `path="*" → /dashboard`, which would
  swallow it.
- **`src/lib/api.ts`** — `ensureToken()` reads the Supabase session. A 401 triggers one
  `refreshSession()`; if that fails it signs out.
- Role and `active` come from **`GET /api/auth/me`**, not the token. Supabase's own `role` claim is always
  `authenticated` — it is the Postgres role for RLS, not ours.

- **`/profile`, My profile** (user menu; `features/profile/ProfilePage.tsx`; every role): your own name, sign-in email
  and password. Save through **`updateOwn` of `useAuth()`**, not `api.updateOwn`: Supabase ends every session when a
  password changes, so it signs in again with the new one and refreshes the name everywhere. A wrong current password is a 422.

> **Never reintroduce `VITE_DEV_EMAIL` / `VITE_DEV_PASSWORD`.** Vite inlines `VITE_*` into the public
> bundle; that put the admin password in shipped JavaScript. Only `VITE_API_URL`,
> `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` belong in `.env`, and all three are public by
> design.

---

## 3. Layout of the code

```
src/
  app/providers.tsx        Query → Router → Toast → Auth → Chat → realtime → Users/Clients/Drivers → Tasks → finance stores → Alerts
  state/AuthProvider.tsx   session + profile; gates the whole tree
  store/                   server state (TasksProvider, AlertsProvider, DispatchRealtimeProvider, …) — Query lives here
  domain/                  FRAMEWORK-FREE: types, status machine, mappers, trail cleaning
  lib/                     api.ts, supabase.ts, queryClient.ts, geocode.ts, singleFlight.ts, dashboardCache.ts, the realtime subscriptions
  features/                dashboard · tasks (+ import) · opsLog · quotes · clients · drivers · shifts · users · profile · auth · chat · map · finance
  components/alerts/       the bell and Alert Centre, alert cards, pop-ups
  components/ThemeSwitch   System / Light / Dark, in the user menu and on the sign-in page (`lib/theme.ts`)
  components/map/          MapCanvas · FitBounds · InvalidateOnResize · RectangleSelect · markers
  ui/index.tsx             the @/ui barrel — hand-rolled wrappers over src/components/ui
  styles/theme.css         every colour, by its job: the light values, then the dark ones (§5b)
```

### The newer screens

- **`/dashboard`** — the first page after sign-in; `/` and unknown addresses go there. Eleven cards, and **one
  `GET /api/dashboard` feeds ten of them**, so they never disagree. The Alerts card reads `useAlerts()` and Active
  Team Members takes names and faces from the roster (shifts come with the answer: nothing refreshes the roster): both are loaded on every page anyway.
  - **Only the page asks** (`useDashboardFeed`, every 60 s and through `LISTS` below). A card reads its part with
    `useCard(select)` and redraws only when that part changed. The key is `['consignments','dashboard']`, so
    `invalidateAll()` covers it.
  - **To add a card**: its component in `cards/`, inside `CardFrame`, and one line in `CARDS` (`registry.ts`: id,
    title, icon, size, smallest size). **Never rename an id**, it is saved in people's layouts. Add it to
    `DEFAULT_LAYOUT` (`layout.ts`) as well if it should be there from the start; people who saved a layout find it
    under Edit → Add. New numbers go into the backend's `dashboard.repository.ts`, `DashboardDto` and `sample.ts`,
    the made-up orders the Add window draws every card with. A card that reads another store checks `useSample()`.
  - **Editing** works on a draft: Cancel drops it, and Save is the only thing that saves. Looking is plain CSS grid;
    `EditGrid.tsx` is the only file that imports `react-grid-layout` (pinned at 2.4.0) and is downloaded on Edit,
    so never import it elsewhere. Both draw with the sizes in `layout.ts`, and `tidy()` makes any saved layout
    drawable. The default is saved as `null`, so a later default reaches those people too. Phones get one column
    and no Edit.
  - **Two copies in the browser**: the last answer in `sessionStorage` (`lib/dashboardCache.ts`), drawn at once on a
    reload if it is from today, holds names of customers and receivers, so every sign-out clears it, next to
    `qc.clear()` in `AuthProvider`. The layout, in `localStorage` per user, holds card ids and places only.
- **A number on the dashboard opens Consignments with exactly the orders it counted.** Make the link with
  `boardLink` (`domain/orderBoard.ts`), never by hand: it puts `board` and, where needed, the customer, driver or
  status id in the URL. What a board means is the server's to say (`utils/orderBoard.ts` there). The page shows it
  as a chip ("Daraz · Due today ×"); × or another tab leaves it. Such a list is filtered by the server and cached
  under `BOARD_LIST_KEY`, so code that reaches the orders list by its exact key has to do the board lists as well.
- **The orders list** is read by `useTasks`, only while Consignments is open: 500 orders per request,
  *Load more* for the next 500, 100 rows per page. Its tabs (`TASK_TABS`, `matchTab`) filter what is loaded:
  every order is in one of Active, Completed, Failed, Cancelled, and New repeats the Active ones the server
  calls `isNew`. The bulk bar has no Unassign on purpose: Change status does it, with a reason. The cache under `['consignments']` is
  `{ tasks, total, pages }`. Select all covers every loaded row that passes the filter, so a selection can
  be longer than the server takes in one request: `store/bulkOrders.ts` (assign, unassign; the table and
  the map both use it) and `useOverrideStatus` split it and answer as one.
- **An order goes by its External ID** when it has one that differs from our number. The server stores our
  number in that field when none was typed, so never test `if (task.externalId)`: `mainNumber` /
  `secondNumber` in `domain/format.ts` are the only place this is decided. Alerts, invoices, quotes and file
  names keep `orderNo`. Emptying the External ID on an edit sends `clientReference: null`, which puts our
  number back.
- **Alerts** — `AlertsProvider` (innermost) also hosts the order view, the live location, the assign picker
  and Change status, so an alert's buttons work on any page. Wording, buttons and what counts as news are
  in `domain/alerts.ts`. `GET /api/alerts/updates`, cached under a root of its own (`ALERT_UPDATES_KEY`),
  holds today's completed pickups and deliveries (also the Alert Centre's **Updates** tab) and the unread
  messages from drivers. Its pop-ups only use room the alerts leave free, last 6 s and make no sound. A completion is new by its **proof ids**,
  never by the group's id, which changes when a late proof joins it.
- **Order chat** — the Chat tab of the order window (`OrderChatPanel`, which reuses `MessageThread`) and
  `ChatBadge` on the order row. Both show only while the server sends `chatUnread` as a **number**; the
  switch is on the server. Operators are no members of these threads and get no inbox message: they learn
  of a new one from `order.chat.changed` and read it. The read mark is **shared by all operators**, so it
  moves only for a driver's message, with the browser tab visible and the thread at the bottom. A message
  refused with `CHAT_CLOSED` reads the chat again at once, so the reason takes the place of the box.
- **Excel import** — `features/tasks/import/`, up to 1,000 rows, sent 100 at a time with a key per row, so
  sending again never makes a second order. An order is created without waiting for its address:
  `pinBacklog.ts` looks up the rest and saves the pins in blocks of 50, also after the window is closed and
  after a reload. So a pin can land while an order is being edited: `TaskCardModal` then puts in only the
  delivery pin, province and postcode and keeps what was typed, and a save without a pin reads the order
  first (`withFoundPin` in `TasksProvider`), because the PUT replaces the whole receiver.
- **Drivers** (`features/drivers/`) — the Consignments shell: tabs, a "Default password" filter and one table;
  the tab rules, search and order are in `domain/driver.ts`. Operators and admins can do the same things. **A driver
  is never deleted**, only deactivated: do not add a button for it. The External ID may be empty, and an imported
  driver may have no phone. **Everyone who reads `DRIVERS_KEY` asks with `includeInactive`**, or a refetch takes
  the inactive ones off this page; `useDrivers()` returns them with `active`, so filter where work is given out.
  **Import from Excel** (`features/drivers/import/`, up to 1,000 rows, 50 a request) shares `FileDropZone`, `MatchStep`
  and `headerMatcher` with the order import. `driverImport.ts` decides who is there already: by email, else External
  ID, else phone **and** name (a phone alone can be shared or handed on, so Review only says whose it is). Skip is the
  default, and Update never touches the email or the password.
- **Shifts** (`/shifts`, `features/shifts/`, operator+) — drivers who work whole shifts at a customer billed by the
  hour (Dynacare; **Bill by driver hours** in the client form, admin). Four tabs in the Drivers shell: Waiting,
  Running, Ended, Closed. The details show where the driver started, ended and is now, on a map. **It is not the
  sign-in** ("On shift"), and it blocks no order.
  - **One read feeds everything**: `useShiftsLive()` (`GET /api/customer-shifts/live`, every 60 s and after
    `shifts.changed` on the alerts channel) gives the Waiting and Running tabs, the number in the menu, the pop-ups and
    the "Dynacare shift" tags. A tag reads `useAlerts()?.openShiftOf`; never start a query per row.
  - **Time is exact to the second**: `clockSeconds` and `shiftSeconds` in `domain/shifts.ts`, and seconds in every field. Nothing is
    rounded but the money, and the server does that. Running times count on the server's clock (`useServerNow`).
  - Every step goes through `useShiftActions`, every reason window through `ShiftWindows` (the pop-ups use it too).
  - Pop-ups: a request for approval and a reported problem stay until somebody acts, except on the Shifts page itself;
    what a driver did fades. Places go to requests, alerts, fading cards, then problems.
  - **On an invoice** (`features/finance/components/invoice-shifts/`, admin): **Add shifts** and the Driver shifts
    block. Operators never get a rate or an amount from the server, so do not show one on the Shifts page.
- **Finance (Clients included, now at `/finance/clients`; `/clients` redirects) and `/users` are
  admin-only.** `App.tsx` nests them under one `AdminOnlyRoute` (`src/app/`), which shows "Not
  available" to anyone else, and `TopNav` hides the Finance dropdown/phone section and Users from
  non-admins. That is presentation — the backend refuses operators with a 403. Operators keep
  the Dashboard, Consignments (Quick quote included), Drivers, Shifts, Map and Chat.
- **`/chat`** — spaces and direct messages, operator+. `ChatProvider` subscribes to a per-user Realtime
  inbox (`chat:<uid>:inbox`); `chatCache.ts` patches messages into the cache because a chat event carries
  the whole message.
- **`/map`** — the dispatch map. **One `/api/map/pins` request feeds the map, the sidebar AND the pin
  widget**, so a badge can never disagree with the rows beneath it. Tab switching, driver filtering and
  search are pure functions over that one array.
  - The view rules live in **`features/map/state/mapView.ts`** — a reducer with **no React import**,
    unit-tested on its own. That file is where the "which pins, which colours, which tab" logic belongs;
    do not re-derive it in a component.
  - `DispatchRealtimeProvider` subscribes to `dispatch:tasks` and **invalidates, never patches** — the
    payload is `{id, op}` (plus `ids` when one statement changed a block of orders) with no data in it, and
    `meta.counts` cannot be recomputed from one row. Its lists are read through `lib/singleFlight.ts`: one
    read at a time, and one more if a change landed during it. A new list to refresh is an entry in `LISTS`.
    `order.chat.changed` on the same topic is handled apart, so a message never refetches the map or routes.
  - **Query key is `['consignments','map',{}]`, deliberately.** `TasksProvider.invalidateAll()` already
    invalidates the `['consignments']` prefix, so assigning a driver refetches the map for free. Under
    `['map','pins']` a pin would keep its old colour until realtime happened to save us.
- **Route planning** — `useDriverRoutes` / `useRouteActions` (`hooks/usePlannedRoute.ts`): one list per
  driver under `['routes','driver',id]`, holding Route 1, Route 2, … Reading a route never calls Google (the
  line is saved on the server), so `TasksProvider.invalidateAll()` and realtime refetch `['routes']` freely.
  Only planning, Recalculate and Optimise (a suggestion, and applying it) call Google.
- **Quotes** — `src/features/quotes/`. `quoteDraft.ts` is the pure draft model (no React) and mirrors the
  backend's `quotes.rules.ts` field list, precision and "changed" test exactly — keep them in step.
  `useQuoteDraft` drives `QuoteEditor`, which every surface shares: `QuickQuoteModal` (button beside
  *New consignment*, with `CustomerPicker` — phone search first, then "+ New customer"), `OrderQuoteTab`
  (the **Quoted price** tab in `NewConsignmentCard` / `TaskCardModal`) and `OrderQuoteReadonly` in
  `ViewTaskModal`, whose price-log entries `historyMerge.ts` folds into Task History. The server
  recalculates every save, so the client only sends inputs, overrides, reasons and the `calcHash` it was
  shown. **Finance → Quotes** is `features/finance/QuotesPage.tsx` at `/finance/quotes` (the four
  `/api/quote-reports` views). On an invoice, `InvoicePricePanel` shows Rate card | Quoted | Charged per
  row and renders "Use card / quoted price" **only for admins** — the backend enforces the same.

**The store/actions split**: mutations in `store/*Provider.tsx` are toast-free and only invalidate;
toasts live in `features/*/hooks/use*Actions.ts` and fire **after** the server answers. Copy that split.

---

## 4. Things that will bite you

- **`@/ui` has no `Field`** — every modal defines its own. There is a `ConfirmDialog` now; use it for
  anything destructive.
- **`Popover` is controlled** (`open` + `onClose`), not a render prop.
- **`DataTable` is hand-written**, not TanStack Table. Columns are `ColumnDef<Row>` objects from `@/ui`.
- **Never define a component inside another component** — it remounts on every parent render and loses
  its state. Row action menus especially.
- **Hooks before any early return.** A role-based `return` above a `useMemo` changes the hook count
  between renders and React throws.
- **Waits in tests are long on purpose** (5 s in `src/test/setup.ts`, 30 s a test in `vite.config.ts`): a busy
  computer made sound tests fail. Do not give one a shorter `timeout`.
- **`src/test/setup.ts` mocks Supabase and `/api/auth/me` globally.** Without it every page test asserts
  against the login screen. Page smoke tests must `await findBy*` — the tree is empty on the first
  synchronous render while the session resolves.
- **Address text is unvalidated on purpose.** City, province and postal code are filled by the picker
  from the geocoder and then left alone — no Zod refine, no DB CHECK, no format enforcement anywhere.
  An operator who edits them is taken at their word. `CA_PROVINCES` still exists, but only as the
  option list for the province `Select`.
- **In the forms, geocoding is one-way: pin → text, never text → pin.** Picking a suggestion or dragging
  the pin fills the fields; editing them afterwards costs no API call and does not move the pin. Only the
  Excel import looks an address up from its text (`geocodeAddress`), one start every 220 ms: the free tier
  refuses a burst of parallel calls.
- **`src/lib/geocode.ts` is TomTom Search, not Photon.** Two shapes to know, both verified against the
  live API: `/search` returns `position` as `{lat, lon}` while `/reverseGeocode` returns it as a
  `"lat,lon"` **string** (read `.lat` off the string and every pin lands at NaN), and Canadian
  `postalCode` is the **FSA only** — the full code is `extendedPostalCode` and is sometimes absent, so
  the field is left empty rather than pre-filled with a three-character stub.
- **Display order is city then province.** "Toronto, ON", never "ON, Toronto".

---

## 4a. Leaflet — every trap this codebase has actually hit

Its default marker icon breaks under the bundler, so **always `L.divIcon`**. Beyond that:

- **Never initialise a map into a container that has not been measured.** Leaflet derives its pixel origin
  from `getSize()` at init, and every marker is positioned against that origin. A zero-width container
  gives half-painted tiles *and* markers placed off-screen.
- **Correcting the size afterwards does not fix the markers.** `setView` to an unchanged centre takes the
  animated-pan fast path, returns early, and never fires `viewreset` — the event layers listen to in order
  to reposition. Markers then only snap into place when something changes their icon, because `setIcon`
  repositions as a side effect. The fix is to gate mounting on a measured container; if you must correct a
  live map, `invalidateSize()` **followed by `fire('viewreset')`**.
- **Gate on `clientWidth`, not `getBoundingClientRect`.** A dialog's entrance transform distorts the
  latter; `clientWidth` reports layout size regardless.
- **Cache `L.divIcon` objects at module level.** A fresh `icon` prop makes react-leaflet call `setIcon()`,
  which rebuilds the marker's DOM element — with a poll running that rebuilds every marker every tick and
  eats the click the operator was making.
- **Leaflet panes are z-index 200–700 and beat Radix's 50.** A dialog opened over a map lands behind it.
  Either `isolate` the map's section (the dispatch map does) or make the map a *pane inside* the dialog
  (the assign picker does) — never a modal stacked over a map.
- **jsdom performs no layout**, so `clientWidth` is 0 and the measurement gate never opens. Tests that
  mount a map shim it deliberately rather than weakening the gate. They must also mock every react-leaflet
  component in use — a missing `Polyline` or `Tooltip` renders as undefined and fails the whole file.
- **Realtime timestamps from a `timestamp` column carry no offset.** The `dispatch:drivers` trigger sends
  `recordedAt` as `2026-12-06T16:34:48.123`; `Date.parse` reads that as the *browser's* local time.
  East of UTC every live fix looked hours old and the out-of-order guard dropped it, freezing the
  driver dot until a reload. `utcIso` (`lib/driverRealtime.ts`) pins it to UTC at the boundary — do
  the same for any other payload built from a `DateTime` column.
- **Never pair `refetchInterval` with `setQueryData` pushes on the same query.** TanStack restarts the
  interval on every cache write, so a steady push stream starves the safety poll forever. The driver
  positions hook runs its 30 s floor on a plain `setInterval` + `refetchQueries`, and a rejected
  push writes nothing (`useDriverPositions.test.tsx` pins both).
- **Driver pins show the driver's face** as a CSS `background-image` layered over the initials, inside
  the colour ring: an expired or failed link paints nothing and the initials show through, with no
  JS. The photo is a signed link that changes on every roster fetch, so `photoIconCache` keys on the
  URL *without* its query and rebuilds an icon at most every 45 min — keying on the full URL would
  rebuild every marker on each roster refetch (the `setIcon` trap above). The roster refetches every
  20 min so a map left open all day keeps live links.

---

## 5. No fixtures

UI with no backend behind it has been removed, and should not come back: COD and fee (columns, totals,
the Task Card's Invoice tab), team, building, requirements, bulk edit, order Delete (the backend has no
order delete by design), the toast-only Label / Docket / Export / Notify / Card view toolbar buttons,
the Auto-Assign tab, the inert Table Settings dropdowns, and the top bar's Reports, Search
and gear. (The Dashboard there now is real, and so is the bell: it opens the Alert Centre.) Per-order label / docket / POD printing is real and stays. Additional services on an
order are real (`consignment_services`), picked from the customer's rate card.

Consignment items are real too. An item is exactly what the API takes and returns:
`barcode` (the Reference column), `description`, `qty`, `weightLb` (the whole line, as typed),
`lengthIn` / `widthIn` / `heightIn`, and a read-only `cubic` the server derives. `derive.cubicOf` uses the
same constant and rounding as the backend so the figure shown before save matches the one after.
Blank figures are `null`, never 0, and render as a dash. There is no package type, line total, product
id or order id anywhere any more.

Finance pages are all on the real API. Service Levels, the earliest of them, is
on `/api/service-levels` through `ServiceLevelsProvider` (TanStack Query, same shape as the old
in-memory store so the rate plan pages did not change). A level is a name, `active` and a
`usageCount`; Delete is offered only at zero usage, otherwise the panel says to retire it, which is
what the API's 409 says too. Every write also invalidates the reference query so the consignment
form's dropdown never offers a level that was just retired.

---

## 5a. Responsive layout — phones, tablets, laptops

The console works from a 360px phone up. Desktop (≥1280px) is the reference look; smaller
widths adapt to it, never the other way round.

- **Breakpoints** are Tailwind's: `sm` 640 · `md` 768 · `lg` 1024 · `xl` 1280. Classes are
  mobile-first. Fixed form grids are `grid-cols-1 sm:grid-cols-N`; list + side-panel pages stack
  below `lg` (the invoice detail below `xl`, because its lines grid needs ~780px).
- **Shared pieces already do the heavy lifting.** `Modal` is a full-width bottom sheet below
  640px (`max-h-[94dvh]`, body scrolls); `Popover` clamps itself inside the viewport; the top
  nav collapses to a ☰ menu below 1024px.
- **Touch sizes live in the primitives**, keyed on `pointer-coarse:` (a finger, at any width) —
  `components/ui/button.tsx` sizes `default`/`sm`/`icon`/`icon-sm` and `ui` `Checkbox` get a
  36px minimum. A mouse never sees the change. Do not add per-page tap-size hacks for these.
- **Inputs are 16px below 640px** (`index.css`), because iOS Safari zooms the page on focus of
  anything smaller and stays zoomed.
- **`useMediaQuery(PHONE_QUERY)`** (`src/lib/useMediaQuery.ts`, true below 768px) is for when the
  DOM must differ, not just the styling: the Consignments list renders `TaskCardList`, and the
  invoice, Drivers, Users and Clients lists render cards on phones. Card actions are **visible
  buttons** (Edit / Deactivate / trash), not the table's ▾ menu, built from the same handler and
  rule helper so the two cannot drift. Drivers is the exception: its cards show the table's own actions
  (Edit, Set password, ▾ with Deactivate). It returns **false in jsdom**, so tests see the desktop
  tree. Never render a phone copy and a desktop copy side by side with one CSS-hidden —
  `getByText` then finds two.
- **Wide money/data grids keep their columns** (`min-w-[Npx]` rows in an `overflow-x-auto` box)
  rather than squashing figures; `DataTable` already scrolls sideways.
- **Heights use `dvh`, not `vh`**, so the phone's address bar and keyboard are allowed for.
  `index.html` sets `interactive-widget=resizes-content` so Android shrinks the page when the
  keyboard opens (keeps the chat composer and sheet footers visible).
- **Maps stacked on phones need a definite height** (`h-[240px] lg:h-full` style) — Leaflet's
  measurement gate in §4a still applies.
- **A fixed-height grid that stacks below a breakpoint needs `auto-rows-max`.** Plain auto rows
  share the box's height, so stacked cards shrink to their `min-h` and an `overflow-hidden` card
  cut its fields off (rate card editor, Step 4). With `auto-rows-max` each card keeps its content
  height and the box scrolls; restore `auto-rows-auto` where the cards sit side by side again.
- **fr grid columns beside wide content must be `minmax(0, Nfr)`.** A bare `1fr` has a min-content
  floor, so a `min-w-[…]` table inside it pushed the order window sideways on a wide screen.

## 5b. Light and dark

- **A component never writes a colour itself**: no hex, no `rgb()`, no `bg-white`, no `text-amber-700`. It uses a
  name from `src/styles/theme.css` (`bg-card`, `text-primary`, `bg-accent-tint` …). A new colour needs a light
  **and** a dark value there. `src/styles/colours.test.ts` checks both.
- **Light is the original look.** Changing a light value changes the console for everyone.
- **What stays light in dark**: the map with its pins and route lines, signatures, documents, printed quotes and
  rate cards. A spot like that carries the class `ix-light`, or its file is on the list in `colours.test.ts`.
  The dark values are inside `@media screen`, so a page printed from the browser is always light.
- **In dark the panels are darker than the page**, and what floats (menus, lists) is lighter than the panels. On purpose.
- **The name of a text colour and of a fill can differ.** `text-primary` is a light indigo in dark, `bg-primary` is
  not: the split is in `index.css` (`--text-color-*`, `--background-color-*`, `--border-color-*`).
- `lib/theme.ts` keeps the choice in this browser (`innovo.theme`; nothing is saved on the server), follows the
  computer on System, and changes the other open tabs too. The small script in `index.html` reads the same key
  before the first paint, so a reload never flashes white: change the two together.
- Do not use Tailwind's `dark:` classes. They are left over in the shadcn parts and do nothing.

---

## 6. STRICT AGENT RULES (non-negotiable)

- **ALWAYS use subagents to read and explore files. The main agent must NEVER read files directly**,
  except small targeted reads required to make an edit.
- **Every subagent prompt MUST state it may read AT MOST 3 files.**
- **Launch multiple subagents IN PARALLEL** when several files are needed — split the files between them.
- **Subagents return only concise summaries, exact signatures, or verbatim quotes of the lines asked
  for — never whole files.**
- **Match the *shipped* `@/ui` / `src/components/ui` components for styling, NOT `master.md`'s prose.**
  The design doc diverges from the build; `master.md` defines the *identity*, the built components define
  the *exact classes*. Reuse existing primitives before adding anything.
- Invoke the **`shadcn` skill** only to install a genuinely missing primitive.
