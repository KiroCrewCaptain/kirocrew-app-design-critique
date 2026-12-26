# Porting notes: built-in → external app

This repository was ported from Kiro Crew's built-in app at
`src/kiro_crew/apps/builtins/design_critique/` (KiroCrew `main` at `390c5315be`),
its dashboard page at `website/src/apps/design-critique/`, its store art and
example screens at `website/public/app-assets/design-critique/`, its catalog
strings (`apps.designCritique.*` in `website/src/i18n/locales/*.json`), and its
tests: the four under the app's own `tests/`, the three
`test/test_design_critique_*.py` files, and the twelve `website` tests
(`src/apps/design-critique/api.coverage.test.ts`,
`src/test/DesignCritique*.test.ts(x)`, `src/test/designCritiqueSendReceipt.test.ts`).

Line numbers below refer to that commit. "Gap" means something the built-in
gets from Kiro Crew that an external app has no public way to get today. Each gap
is a Kiro Crew change, not a change here.

## What carried over unchanged

- `app.json` `name` (`design-critique`), so adoption can map an existing
  built-in record onto this one. The `version` started equal to the built-in's
  (`1.0.0`) and only moves up: adoption matches it against Kiro Crew's pin of one
  commit here, and a later commit's patch bump is what shows an adopted user the
  update (see [Fixes since the port](#fixes-since-the-port)). `permissions`
  (plus `hiddenSessions` from `1.0.4`, gap 2), `skills`, `defaultEnabled`,
  `platform`, `tags`, `highlights`, `description`, `useCases` and `configuration`
  are the built-in's; `tests/test_manifest_contract.py` compares them with the
  built-in's manifest (`tests/fixtures/builtin-app.json`).
  Like the built-in, the app declares no agent: the critic persona travels in the
  prompt (`ui/src/prompts.ts`) and runs on the host's default agent.
- `skills/design-critique/`, byte for byte except one sentence of `SKILL.md`
  (below): the checklist and the six capture scripts.
- Every route's method, path, validation and response shape, the job registry,
  the probe-PNG cache, the SSRF checks and DNS pins, the `git clone` hardening,
  and the clone/probe TTL sweep. The data location carried over until `1.0.4`,
  which moved it to the app's own data directory (see
  [Changes made here](#changes-made-here)).
- The page's markup, inline styles and behaviour (`ui/src/`), and its strings
  in all 12 dashboard locales.

## What changed, and why

| Built-in | Here | Why |
|---|---|---|
| `"backend": {"routes": "backend.routes:register_routes"}` (`app.json:33`) | `"backend": {"hooks": {"routes": "backend.routes:register_routes"}}` | Top-level `backend.routes` is read only by the built-in boot loop (`dashboard/routes/system.py:235`, `BUILTIN_NAMES`). An installed app's routes go through `RouteRegistry` (`apps/route_registry.py`). |
| `register_routes(app: web.Application)` adding five routes to `app.router` (`backend/routes.py:1602-1609`) | `register_routes(ctx) -> list[Route]`, handlers `(request, ctx)` | The `hooks.routes` contract. `Route` is the app's own frozen dataclass (`backend/_host.py`), accepted structurally from App Kit level 1. The paths are relative (`/discover`); the registry serves them under `/api/apps/design-critique/`, the built-in's URLs. |
| `_require_enabled` on every route (`backend/routes.py:631-641`, private `apps.manager.is_app_enabled`) | Removed | The registry takes an app's routes down on disable, so a disabled app answers 404. The `app_disabled` 403 is gone; the page never branched on it. |
| `require_owner_dashboard_request(request, "design_critique.discover")` (`backend/routes.py:47`, `:656`) | `ctx.require_owner(request, "discover")` | The level-1 owner gate. The host prefixes the app's own name, so a denial is now audited as `design-critique.discover` (was `design_critique.discover`). A gateway without the seam refuses every dashboard caller of discover and render, the owner included. App tokens still skip the gate, as before. |
| `_SKILL_DIR` from `Path(kiro_crew.__file__)` (`backend/routes.py:62-64`) | `_host.app_root() / "skills/design-critique"` | The skill ships in this repository. |
| `from kiro_crew.apps.builtins.design_critique...` | `from . import _host` | Hook files load into a synthetic package; relative imports are the documented form. |
| `SKILL.md:66` told the agent to find `<skill-dir>` with `python3 -c "import kiro_crew ..."` and the built-in's install path | `<skill-dir>` is the directory the `SKILL.md` was loaded from | That path does not exist for an installed app. |
| `iconUrl` / `heroImage*` / `heroImageDetail*` as `/app-assets/...` SVGs, `screenshots` as an `/app-assets` PNG (`app.json:66-79`) | `iconPath` / `heroImage*` / `heroImageDetail*` / `screenshots` as repo-relative PNGs under `assets/` | A registry app's art is repo-relative, and the catalog refuses SVG for a non-builtin source. The PNGs were rendered from the built-in SVGs (icon 512×512 on an opaque tile with the theme tokens fixed, heroes 1200×675, detail heroes 1200×288); the SVGs are kept beside them. |
| `ui.pages` `[{"route": "/design-critique", "icon": "PencilRuler"}]`, page compiled into the dashboard (`app.json:36-44`, `website/src/apps/builtinRegistry.ts:64`) | `ui.entry: "dist/index.mjs"` (committed ESM bundle built from `ui/src/`), `ui.pages` `[{"route": "/apps/design-critique"}]` | An installed app ships its page as a bundle AppHost loads. The legacy `/design-critique` route and glyph of an ADOPTED record come from Kiro Crew's adoption pin, never from this manifest. |
| "See an example" images at `/app-assets/design-critique/samples/*.png` (`website/src/apps/design-critique/constants.ts:283`) | `ui/samples/*.png`, resolved against the bundle's own URL (`/apps/design-critique/ui/samples/`) | The gateway serves an app's `ui/` tree beside its bundle. |
| App Store copy keys in the dashboard catalogs (`website/src/components/appstore/appManifest.ts:178-195`) | `l10n` block in `app.json` for the 11 non-English locales | The listing copy travels with the app. It is the `manifest` subtree of `ui/i18n/<locale>.json`, kept equal by a test. |
| `"license": "MIT"` (`app.json:7`) | `"license": "Apache-2.0"` | The built-in's code shipped under Kiro Crew's Apache-2.0 licence, which is this repository's `LICENSE`; the manifest now says the same. Adoption does not compare it. |
| No `minKiroCrewVersion` | `"minKiroCrewVersion": "0.15.0"` (`0.13.0` until `1.0.4`) | `0.13.0` was the first release line that can carry App Kit level 1 (PR #27517). Kiro Crew 0.12.0 has none of it: its `RouteRegistry.register_app_routes` skips any item that is not its own `AppRoute` ("skipping non-AppRoute item"), so every route of this app answers 404 there, the page loses its checklist and folder, repository and site critiques cannot start. From `1.0.4` the backend takes its gateway controls from the backend SDK at App Kit level 18, which no release before the 0.15.0 line has (0.13.x is at level 9, 0.14.x at 14): there every folder, repository and site critique would answer 503. The floor makes those releases refuse the install, or the update from `1.0.3`, which keeps working there, instead. |

## Gateway controls: the public backend SDK, through `backend/_host.py`

Nothing in `backend/` imports `kiro_crew`. The built-in also called gateway
functions that have no `ctx` seam, and dropping any of them would weaken the app
(the sandbox, the SSRF rule, the credential-path floor). Until `1.0.4` this copy
reached them by their private module names; it now takes each from the gateway's
public backend SDK, `kiro_crew.apps.backend_sdk`, which delegates to the same
control by reference. `backend/_host.py` resolves each name on its own, only from
a gateway whose `SDK_LEVEL` publishes it (`SDK_NAMES`, pinned by
`tests/test_no_host_imports.py`), with a stand-in for a gateway that lacks it.
Every security stand-in refuses (`tests/test_host_stand_ins.py`), and discover and
render answer 503 `host_unsupported` before touching a file when the sandboxed run
or the data directory is missing. With every name present the app needs App Kit
level 18, which is the `minAppSdkLevel` Kiro Crew pins it at.

| Name (App Kit level) | Built-in use (private name) | Without it |
|---|---|---|
| `run_sandboxed_async` with `max_output_bytes` (17), `OutputLimitExceeded` (17) | every `git` / `node` child: `sandbox.sandboxed_spawn_argv_async`, `create_subprocess_limited`, and the app's own capped drain, process group and tree kill (`platform_compat.kill_and_reap`, `IS_POSIX`, `CREATE_NEW_PROCESS_GROUP`), which the SDK's run now does | no subprocess |
| `trusted_git_bin` (18) | `platform_compat.trusted_git_bin` | no `git`, so no clone |
| `address_is_not_public` (14) | `link_unfurl.address_is_not_public`, the SSRF vet of every repo / URL target | no address is public: only a typed loopback preview passes |
| `DENIED_ROOT_PARTS` (17), `is_sensitive_path` (7), `contains_sensitive_path` (7) | `security.DENIED_ROOT_PARTS`, `is_sensitive_path`, `path_contains_sensitive`, the local-folder guard | every local folder is protected |
| `is_link_or_junction` (7), `rmtree_force` (7) | `platform_compat`'s, for junction-safe walks and clone removal | the app's own equivalents |

The data home (`config.paths.config_dir`, for `<data home>/uploads`) is gone too:
the app writes only under `ctx.data_dir` (below).

## Remaining gaps

1. **Closed: the gateway functions above.** Since `1.0.4` every one is a public
   backend SDK name; on a gateway older than the level a name needs, the
   stand-ins keep that failure closed and reported (`ctx.health`).
2. **Closed: hidden worker slots.** The page opens its critique and follow-up
   slots with `mode: "design-critique"` (`ui/src/api.ts`), which keeps them out of
   the chat sidebar. The built-in's `seams.py` registered that mode; since `1.0.4`
   this copy declares `permissions.hiddenSessions: true` and names itself
   (`embed_app`) on the create and on every send, so the gateway accepts the mode
   as this app's own. A Kiro Crew release that no longer ships the built-in keeps
   the mode registered from its adoption pin (`deletedCopy.workerSlotModes`), so
   a page still on an earlier copy keeps working too.
3. **Execution trust.** A built-in's in-gateway Python is exempt from the
   third-party execution gate (`src/kiro_crew/apps/execution.py:393`
   `is_builtin_app`, `:719` `app_execution_denied`). This copy's hooks load only
   when the operator trusts it. Adoption must carry a repository-bound grant for
   existing users, as for the other first-party apps.
4. **HEIC photos.** The dashboard's composer converts a HEIC/HEIF photo to JPEG
   before upload (`website/src/utils/composerUpload.ts:14`,
   `website/src/utils/heicImage.ts`). That converter is not in the App Kit; here
   a HEIC file is uploaded as it is (`ui/src/composerUpload.ts`). Oversized
   rasters are still downscaled (`ui/src/resizeImage.ts`, copied).
5. **Chat send transport.** The receipt contract of the dashboard's
   `chat-core/transport/sendTurn.ts` is restated in `ui/src/sendTurn.ts`
   (deadline, refusal, indeterminate). The SDK exports no send helper for an app
   that posts to its own hidden slot.
6. **Dialog focus trap.** `ui/src/focusTrap.ts` restates
   `website/src/hooks/useDialogFocusTrap.ts` without its remote-Crew stand-down
   (`useLocalCrewHidden`, `:9`) and its WebKit IME latch (`useDocumentImeLatch`,
   `:8`); a key the IME is still composing is left alone.
7. **Theme tokens.** The page's inline styles read the dashboard's CSS custom
   properties (`var(--accent)`, `var(--muted)`, …). They are what makes the page
   follow the theme, and nothing in the App Kit documents them as a stable
   surface yet.
8. **Store listing localization.** The catalog's publish step does not carry
   `l10n`, so a store row that is not installed shows English; an installed copy
   is localized from its own manifest.
9. **Sidebar glyph on a fresh install.** The `PencilRuler` glyph and the
   `/design-critique` route are shown only for an adopted record (from Kiro
   Crew's pin). A fresh install lives at `/apps/design-critique` with the
   `iconPath` image.
10. **Author.** `app.json` keeps `"author": "kirocrew"`, the built-in's value; the
    catalog's publish step refuses a manifest-asserted reserved author, so
    attribution goes on the catalog row.
11. **Core still names the app** while the built-in ships:
    `src/kiro_crew/apps/builtins/__init__.py`, the built-in copy itself,
    `website/src/apps/builtinRegistry.ts`,
    `website/src/components/appstore/appManifest.ts` and the
    `apps.designCritique.*` catalog keys. With gaps 1 and 2 closed, the Kiro Crew
    release that pins `1.0.4` removes them.

## UI

The page is `ui/src/`, ported from `website/src/apps/design-critique/` with the
same markup, inline styles and behaviour. `npm run build` in `ui/` writes the
committed `ui/dist/index.mjs`; CI rebuilds it and fails on a difference.

| Built-in | Here |
|---|---|
| Plain same-origin `fetch` to `/api/chat`, `/api/chat/slots`, `/api/upload/file` and this app's routes (`api.ts`) | The host's scoped client, `useAppApi().raw`, bound once at the page root (`ui/src/appApi.ts`); a path outside `permissions.api` is refused in the browser |
| `api/apiError.toApiError` | `ui/src/appApi.ts` `ApiError`, with the server's own sentence |
| `chat-core/transport/sendTurn` | `ui/src/sendTurn.ts` (gap 5) |
| `utils/composerUpload` | `ui/src/composerUpload.ts` over `ui/src/resizeImage.ts` (gap 4) |
| `utils/fileTokens.mdImageDest` | `ui/src/fileTokens.ts`, copied |
| `components/Clickable`, `components/ErrorNotice` | the same components from `@kirocrew/app-sdk/ui` |
| `hooks/useImeGuard`, `i18n/format.fmtRelative` | the same from `@kirocrew/app-sdk` |
| `hooks/useReducedMotion` | `useReduceMotion` in `ui/src/hooks.ts`, the same live media-query reader |
| `hooks/useDialogFocusTrap` | `ui/src/focusTrap.ts` (gap 6) |
| `hooks/useMenuKeyboard` (the History menu) | `ui/src/menuKeyboard.ts`, restated with the same arrow, Home/End and Tab contract and the same two gaps as the focus trap (gap 6) |
| `i18n/format.fmtNumber` and i18next's plural pick (`count`) | `fmtNumber` and the plural lookup in `ui/src/i18n.ts`: `<key>_zero` for 0 when present, then `<key>_<CLDR category>` for each catalog's own language, then the bare key |
| `framer-motion` (`Motion.tsx`) | the same two keyframe loops through `Element.animate`; reduced motion still swaps in the still forms |
| `i18n/t.i18nT` with `apps.designCritique.*` keys | `t()` in `ui/src/i18n.ts` over `ui/i18n/<locale>.json` (all 12 dashboard locales): the subtree, plus `pages.chatPage.send_failed` and `api.client.unexpected_server_response` as `common.*`. Exact locale, then base language, then English |

## Fixes since the port

Each change that landed on the built-in after the port (Kiro Crew `main` after
`390c5315be`), carried here so a user on this copy has it too. Version `1.0.1`,
except where a row names a later one.

| Kiro Crew commit | What a user sees | Here |
|---|---|---|
| `7b6615672f` (#27392) | The rail's `History (n)`, the screen list heading, the preview hint, the step labels, the composer's access, start and remove labels and a finding's fallback title and `Fix` / `Suggestion` read in the user's language. The History button says it opens a menu and whether it is open; the menu is a real `role="menu"` (arrows, Home/End, Tab kept inside), Escape closes it and returns focus to the button, a click outside closes it | `ui/src/DesignCritiquePage.tsx`, `Composer.tsx`, `FindingRow.tsx`, `ui/src/menuKeyboard.ts`, the catalogs |
| `97a2492dcb` (#29536) | "Critique this flow · 1 screen" in the singular, and every language's own plural forms for it | `_one` / `_other` (and `_few` / `_many`) keys, the plural lookup in `ui/src/i18n.ts` |
| `bf07772aad` (#29673) | The Ask layer's question field has an accessible name, not only a placeholder | `aria-label` in `ui/src/AskLayer.tsx` |
| `4e9d75ec16` (#29665) | The composer's title, start button, staged hint, link placeholders and render hint, and the rail's reading lines, are translated; the link field is named; five `utils` hints are translated in the languages that still had English | `ui/src/Composer.tsx`, `DesignCritiquePage.tsx`, the catalogs |
| `9cb676ad18` (#30155) | The empty history list, the "What you'll get" list, a history entry's screen count, a step's finding count, the flow screen count, the screen fallback name and the ask-error lines are translated, counts in plural form. A critique that fails in the background no longer also raises an English "Critique failed:" toast; the rail's failure notice is what shows it | `ui/src/DesignCritiquePage.tsx`, the catalogs |
| `259187cd18` (#30519) | A flow finding's step range reads "steps 1–4" in the user's language; a flow finding with no steps shows its translated "flow" badge and no range line; an empty screen label falls back to a translated "Screen" | `ui/src/FindingRow.tsx`, `DesignCritiquePage.tsx`, `utils.ts` |
| `8a378ff444` (#30299) | The waiting screen's title, placeholder and footer, and the scoping picker's found, picked and flow counts, fallback group and `From links` / `Guess` tags, are translated | `ui/src/WaitingScreen.tsx`, `ScopingPicker.tsx`, the catalogs |
| `b031b3537d` (kirodotdev/KiroCrew#33014), version `1.0.3` | The blocked card's **Fix my access** button tells a screen reader whether the access steps are open, and names the steps box it opens | `aria-expanded` and `aria-controls` in `ui/src/Composer.tsx`, `ui/tests/DesignCritiqueAccessToggle.a11y.test.tsx` |

The tests those changes added are in `ui/tests/` (`DesignCritiqueChrome`,
`ComposerLabels`, `PageText`, `ScopeTags`, `StepRange`, `WaitScope` and the
updated `StartLabel` i18n tests, `DesignCritiqueInputNames.a11y.test.ts`), with
the move-only refactor's rows that this copy lacked (`api.typedErrors.test.ts`
and `uploads.test.ts`, less the dashboard-only HEIC and 429-relabel rows). The
backend, the skill and the manifest have not changed on the built-in since the
port.

## Changes made here

Changes that started in this repository rather than on the built-in.

| Version | What a user sees | Here |
|---|---|---|
| `1.0.2` | A critique's failure lines (a reply in no readable format, a run that is no longer available, an upload that returned no files, a lost ask or scan, a run that did not finish) are translated; they were English literals the page showed as they were. The "didn't finish", "still working", more-than-20-screens, not-an-image, start-button, picker and "Unrecognised" lines, which every other catalog shipped in English, are translated too | `ui/src/DesignCritiquePage.tsx`, `ui/src/api.ts`, the catalogs, `ui/tests/DesignCritiqueErrorText.i18n.test.tsx` |
| `1.0.4` | Nothing changes in use on Kiro Crew 0.15.0 or later, the new `minKiroCrewVersion`; an older one keeps `1.0.3`. The backend takes every gateway control from the public backend SDK instead of private module names (App Kit level 18), and runs each `git` / `node` child through the SDK's sandboxed run, which caps its output and kills its whole tree on a timeout or a cancel as before. Clones, probe captures and rendered screens are written to the app's own data directory (`ctx.data_dir`) instead of the data home's shared uploads folder; critiques saved earlier keep their images where they are. The manifest declares `permissions.hiddenSessions: true` and the page names itself (`embed_app`) when it opens or sends to a critique chat, so those chats stay off the session list without the built-in's seam | `backend/_host.py`, `backend/routes.py`, `app.json`, `ui/src/api.ts`, `tests/` |
| `1.1.0` | A report can be exported as Markdown or JSON (#19), and ticked findings open in a new chat (#21). Fixes: #8, #10, #12, #15, #16 and #18 | `ui/src/exportReport.ts`, `ui/src/fixMessage.ts`, `ui/src/DesignCritiquePage.tsx`, `backend/routes.py`, `skills/design-critique/scripts/ensure-playwright.mjs` |

## Tests

| Built-in test | Here | Change |
|---|---|---|
| `tests/test_backend_routes.py`, `tests/test_backend_routes_probe_cache.py`, `tests/backend_routes_helpers.py` | same names | Handlers are called as `handler(request, ctx)` (`H` in the helpers). The mount test became `test_register_routes_returns_the_builtins_route_table`. The host functions are `tests/host_double.py`, installed for every test by `conftest.py`, which also blocks any installed `kiro_crew`. `kiro_crew.testing.links.make_dir_link` became a local helper. |
| `tests/test_windows_portability.py` | same | Since `1.0.4` the process group is the gateway's run's, so the test pins that `_run` starts no process itself. |
| `tests/test_manifest.py` | same, plus `tests/test_manifest_host_parser.py` | The built-in router's single-segment rule (`test_ui_route_is_single_path_segment`, `test_route_guard_regex_rejects_nested_paths`) and the `/app-assets` URL check (`test_declared_asset_urls_present`) were about the built-in's own page route and asset URLs, which this copy does not have; `tests/test_manifest_contract.py` checks the `/apps/<name>` page and the repo-relative PNG art instead. The cases that asked Kiro Crew's own parser (`test_manifest_validates_with_no_errors`, `test_discovery_includes_design_critique`, `test_default_enabled_is_false_in_discovery`) moved to `tests/test_manifest_host_parser.py`, which runs `AppManifest.validate` and the parsed fields from a real Kiro Crew checkout named by `KIROCREW_SRC`; CI's `host-parser` job runs it against a pinned Kiro Crew commit, and a plain offline run skips it. |
| `test/test_design_critique_owner_gate.py` | `tests/test_owner_gate.py` | The gate is `FakeCtx.require_owner`; the token middleware's scope rule is restated. Adds: bare operation names, the host's refusal returned unchanged, no seam refuses the owner, an app token never asks. |
| `test/test_design_critique_ssrf_guard_fail_closed.py`, `test/test_design_critique_capture_site_resolver_rule.py` | `tests/test_ssrf_guard_fail_closed.py`, `tests/test_capture_site_resolver_rule.py` | Paths point at this repository's `skills/`. |
| `website` tests (12 files: `api.coverage.test.ts`, ten `DesignCritique*.test.ts(x)`, `designCritiqueSendReceipt.test.ts`) | `ui/tests/`, all twelve with the same cases | Run by vitest with SDK stand-ins (`ui/tests/stubs/`). The i18n tests use `ui/tests/i18nTestKit.ts` over the app's catalogs instead of i18next. `DesignCritiquePromptImages` parses with `micromark` (CommonMark) instead of the dashboard's `MarkdownRenderer`. |
| (none) | `tests/test_no_host_imports.py`, `tests/test_host_stand_ins.py`, `tests/test_manifest_contract.py`, `ui/tests/i18n.test.ts`, `ui/tests/hostBoundary.test.tsx` | The pinned host table and that every stand-in refuses; the bundle's imports, the manifest's parity with the built-in and its `l10n` block, an adoptable tree; catalog coverage; the scoped client, uploads and the animations. |

Kiro Crew tests that use the `design-critique` name as a fixture or slot-mode
literal (`test/test_chat_slot_mode.py`, `test/test_denied_root_parts_shared.py`,
`test/test_owner_gate_file_readers.py`, `test/test_dashboard_chat_api_chat.py`
and the other chat-slot tests) stay in Kiro Crew and follow gap 2 and gap 11.

## What Kiro Crew keeps doing

The release that adds adoption still ships the built-in. A user's built-in record
moves onto this repository at the commit Kiro Crew pins; a record that cannot
move keeps running the built-in copy, unchanged. The KiroCrewApps catalog row
switches from `builtin` to `git` at that same commit in the same release, and the
adoption pin and the catalog row must name the same full 40-hex commit of this
repository (see the personal-shopper port's PORTING.md, "Release handoff", for
the exact steps).
