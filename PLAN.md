# Straye

An open-source design canvas for product teams and the agents working with them: real HTML and CSS on an infinite
canvas, live multiplayer, and an MCP server so coding agents can read and write designs. Hosted at straye.dev (the app
and API on subdomains, e.g. api.straye.dev), self-hostable with `docker compose up`.

Straye began as a fork of Pallo Canvas. The editor, document model, accounts and organisations carry over; the
backend, loading path and self-hosting are being rebuilt.

## Licence

- AGPL-3.0 (LICENSE). Third-party notices in NOTICE.
- Contributions: DCO sign-off (CONTRIBUTING.md).

## Product decisions

- Accounts: Better Auth email and password (8 characters minimum), passkeys, and an OAuth 2.1 provider for MCP
  clients. Invites keep working as they do; open self-serve sign-up is added alongside them (a personal workspace,
  email verification required).
- Teams are workspaces: a controller team, client workspaces it manages, roles admin, editor, viewer and guest, seat
  limits and per-workspace features.
- Canvas renders real HTML and CSS. Flex and grid layout, components and team libraries, breakpoints, prototyping,
  tokens with light and dark values, pen tool and booleans, shaders and video fills, Rive and Spline embeds, Figma
  paste.
- Export PNG, JPG, WebP, SVG, PDF, and code (JSX plus Tailwind, HTML with SEO semantics and head tags).
- No hosted websites: code export is the way out.
- MCP server with 61 tools over Streamable HTTP, signed in with a Straye account or an access key.

## Target architecture

- **Backend: Convex only** (US East). Accounts, teams, files, comments, versions metadata, and live sync.
- **Live sync:** Yjs (packages/doc) per page. An append-only `updates` table plus chunked `snapshots` (at most 1 MiB
  per row); clients subscribe to updates after their cursor. Compaction runs in a Node action, one page at a time.
  Cursors through batched replay, who is in a file through presence.
- **Files:** R2 when hosted, Convex storage when self-hosted, behind one storage interface.
- **Rendering** (agent screenshots, PDF export, thumbnails): Cloudflare Browser Rendering called from Convex; an
  optional Chromium container when self-hosted.
- **App:** a static shell on a CDN, no SSR, cached by a service worker, painting from a persisted query cache.
- **Self-host:** `docker compose up` with the Convex backend (SQLite), Caddy serving the app with TLS, MinIO or local
  disk, optional Chromium and SMTP.

## Performance targets (enforced by a Playwright suite in CI)

- Repeat dashboard open with data: under 300 ms.
- File reopen to first paint: under 500 ms.
- First visit on 4G: under 1.5 s.
- 60 fps drag on a page with 5,000 layers.

## Repo layout

```
convex/            Convex functions, schema, Better Auth component
src/               The app (routes, components, lib)
src/editor/        The editor: canvas, panels, shortcuts, sync client
packages/ui/       UI primitives and tokens (Base UI)
packages/doc/      The document model (Yjs) and its operations, shared by editor, sync and MCP
```

## Document model

A file is a shell doc plus one Yjs doc per page:
- `pages`: ordered list of `{ id, name, background }`.
- `nodes`: map of node id to `{ type, parentId, index, name, styles, text?, svg?, locked, hidden, pageId }`. Types:
  frame, rectangle, text, svg, shape. Images are fills. Top-level frames are artboards.
- `tokens`: map of token name to `{ type, light, dark, description }`.
- `styles` is a CSS property map (camelCase), rendered as inline style. Flex and CSS grid are the layout systems
  (`packages/doc/src/grid.ts`).
- Breakpoints: a top-level frame can have breakpoint frames (`breakpointOf` plus an `overrides` Y.Map) that draw its
  layers at another width, storing only what differs, as instances do.
- `libraries`: map of library file id to the version of that team library the file uses.

## Milestones

0. **Repo.** Fork, clean-up, rename to Straye, remove site hosting and the legacy whole-file rooms, fresh history,
   CI (typecheck, lint, tests).
1. **Convex sync.** Updates and snapshots tables, compaction, batched-replay cursors, presence, replacing the
   Durable Objects, with the editor unchanged on top.
2. **Worker routes into Convex.** Assets through R2, fonts, versions, libraries, the MCP HTTP action, Browser
   Rendering, email; a static shell build; the Worker deleted.
3. **Instant load and canvas performance**, plus the Playwright perf suite.
4. **Self-serve sign-up, personal workspaces, rate limits.**
5. **Self-host** with docker compose, docs, then the open-source pass.

## Feature plans

- [3D transforms, live animation, Rive and Spline](plans/3d-motion-embeds.md)
