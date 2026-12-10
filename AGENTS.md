# Nollie

Open-source design canvas (fork of Straye / Pallo Canvas), reworked to run as a standalone self-hosted Node.js + SQLite + Hocuspocus app without Convex, Better Auth, or `ee/` billing.

- User-facing brand strings are **Nollie**; internal workspace package names (`@straye/doc`, `@straye/ui`), CSS variables, and browser storage keys (`straye:*`, `straye-query-cache`) remain unchanged.

## Layout

| Path | Purpose |
|---|---|
| `src/` | React + TanStack Router SPA (`src/routes/`), editor (`src/editor/`), RPC/live clients (`src/lib/`), and MCP tool implementations (`src/lib/server/mcp/`) |
| `server/` | Hono + Node backend: `db/` (`node:sqlite` behind a `Db` interface), `blobs/` (local disk default or S3/R2), `auth/` (OIDC + `DEV_AUTH=1`), `rpc/` (`POST /api/rpc/:module/:fn` + `GET /api/events` SSE), `sync/` (Hocuspocus Yjs WebSocket on `/ws`), `routes/`, `mcp/` (`/mcp` Streamable HTTP) |
| `packages/doc/` | Yjs document model, layout/boolean engines, and specs (`@straye/doc`) |
| `packages/ui/` | Design system tokens and base components (`@straye/ui`) |
| `packages/cli/` | Local CLI (`straye`) |
| `site/`, `deploy/` | Legacy marketing/deploy dirs: leave untouched unless explicitly asked |

## Commands

Requires Node.js 24+ (for `node:sqlite`) and `bun`.

```bash
# Start backend on :3001 (serves dist/ when built; ws://127.0.0.1:3001/ws)
DEV_AUTH=1 DATA_DIR=/tmp/nollie-dev bun run server

# Vite dev server with HMR on :5174 (proxies /api, /assets, /docs, /mcp, /ws, /sync to :3001)
bun run dev

# Build static SPA into dist/
bun run build

# Checks
bun run typecheck        # tsc --noEmit
bun run test             # vitest run
bun run lint             # biome check . (note: preexisting noComponentHookFactories error in src/components/icons.tsx)
```

- When serving production `dist/` via `bun run server`, run `bun run build` after `src/` or `packages/` edits so `:3001` picks them up.

## Architecture & Conventions

### Backend (`server/`)
- **Database**: `node:sqlite` (`DatabaseSync`) wrapped behind `Db` (`get`, `all`, `run`, `transaction`) in `server/db/types.ts` and `server/db/sqlite.ts`, with schema in `server/db/migrations/001_initial.sql`.
- **Auth**: Single default workspace auto-created on first sign-in (`DEFAULT_WORKSPACE_NAME`, default `"Nollie"`). First user (or emails in `ADMIN_EMAILS`) gets `admin`; later OIDC sign-ins auto-join matching `AUTO_JOIN_DOMAINS` (or any domain if unset) as `editor` unless an invite already scopes them (e.g. `guest`). Set `DEV_AUTH=1` for local email dev login; set `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, and `SITE_URL` for primary SSO; optionally set `EXTERNAL_OIDC_ISSUER`/`CLIENT_ID`/`CLIENT_SECRET`/`LABEL` for invited external users alongside reusable `/join/<token>` magic links.
- **RPC + Live Updates**: `src/lib/rpc.ts` (`callRpc`) + `src/lib/live.ts` (`useQuery`, `useMutation`, `useAction`) call `POST /api/rpc/:module/:fn` and invalidate React Query caches via SSE (`GET /api/events`). All query/mutation names and types live in `src/lib/api.ts`.
- **Blobs & Static SPA**: `server/routes/assets.ts` serves uploaded `ASSET_KEY` blobs (`assets|thumbnails|exports|fonts/<id>/<24hex>.<ext>`). When `staticDir` is configured (`./dist` if present, disable with `STATIC_DIR=none`), non-blob `/assets/*` requests fall through to `server/routes/static.ts`, which serves static bundles and falls back to `index.html` for client routes.
- **Sync**: `src/lib/sync/hocuspocus-connect.ts` connects per-page and shell Yjs docs to `ws://<host>/ws` (backend accepts both `/ws` and `/sync`), persisted in `yjs_docs` (`file_id`, `doc_name`, `state`).

### Editor (`src/editor/`)
- **Rotated geometry invariant**: CSS `left` and `top` position a node's **unrotated** box before `transform: rotate(...)` rotates around its center, whereas `store.rect(id)` returns the rotated axis-aligned bounding box (AABB). When reparenting or framing (`wrapInFrame`, `unwrapFrame` in `src/editor/actions.ts`; `placeNodes` in `src/editor/canvas/layout.ts`), always compute the unrotated origin via `quadOf(store, id)` (`cx - width / 2`, `cy - height / 2`) rather than `rect.x`/`rect.y`.
- **Clipboard paste**: Native Nollie copies (`own: true` in `src/editor/clipboard.ts`) preserve copied `(left, top)` when pasted into non-flex frames/components whose bounds intersect the copied coordinates; external/unpositioned pastes and out-of-bounds copies center inside the target frame.

### UI (`packages/ui/`)
- Design tokens in `packages/ui/src/styles.css` use `oklch()` with unified hue ramps (`285` cool dark/canvas neutrals, `260` blue accent + `256` specular highlights, `26` danger, `88` warn, `286` violet).
- Primary and danger gradient buttons animate smoothly across hover via CSS `@property --btn-top` and `--btn-bottom` in `packages/ui/src/styles.css` and `packages/ui/src/button.tsx` (keep `background-color` fallbacks so transitions never flash transparent).

### Testing
- Default Vitest environment (`vitest.config.ts`) is `edge-runtime`; server tests in `server/*.test.ts` opt into Node via `// @vitest-environment node` and test against `openSqlite(":memory:")` + temp blob dirs.
- Prefer TDD (write failing behavior test first, then fix) for editor geometry, clipboard, and server changes.

## Working Style

### Verify before assuming
- Understand existing code first, reuse established helpers and conventions, and verify doc claims against the current checkout and environment.
### Minimize code and complexity:
- Prefer, in order: (1) reuse existing code, (2) simplify, consolidate, or delete existing code so the change fits, (3) add as little new code as needed.
- Add helpers, abstractions, options, dependencies, or state only when they reduce overall complexity (a single caller is not enough). Derive state rather than duplicating it, and extend existing mechanisms instead of building parallel ones.
- Never trade correctness, readability, security, or data integrity for fewer lines.
- If relevant (e.g. if the change is more than simply changing copy or formatting), address this explicitly in summaries: *"Could this change be made smaller or simpler by removing, reusing, or consolidating existing code?"* Justify why you did not make that decision.

### Be deliberate about tests:
Tests should protect meaningful behavior, realistic regressions, edge cases, public contracts, and important invariants.
For each test, be able to identify the failure or regression it is intended to catch. If that value is unclear, reconsider whether the test is necessary.

- Prefer fast Vitest unit/integration tests (`src/`, `packages/`, `server/`) over Playwright E2E; reserve browser tests for flows that genuinely require a real browser runtime.
- End to end tests should only really validate critical user flows and integration points between major subsystems.
- Skip redundant multi-layer assertions, implementation-detail mirrors, tautologies, or coverage for its own sake.

### Review before finishing
- Audit your diff and strip out any added helper, abstraction, state field, or test you cannot justify. If you introduced a parallel mechanism, explain why the existing one could not be extended.
