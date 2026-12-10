# Nollie

> This is a fork of Straye (which began as a fork of Pallo Canvas), reworked to run better standalone.

An open-source collaborative design canvas backed by Node.js, SQLite, and Hocuspocus. Nollie renders real HTML and CSS on an infinite canvas and exposes an MCP server for coding agents.

- **Canvas:** flex and grid layout, components and libraries, breakpoints, prototyping, light/dark tokens, vector boolean ops, shader and video fills, Rive and Spline embeds, and Figma paste.
- **Export:** PNG, JPG, WebP, SVG, PDF, JSX with Tailwind, and semantic HTML.
- **Agents:** 61 MCP tools over Streamable HTTP (`/mcp`) with access-key authentication.
- **Teams:** workspaces with admin, editor, viewer, and guest roles.

## Develop

Requires [Node.js](https://nodejs.org) 24+ (for `node:sqlite`) and [Bun](https://bun.sh).

```bash
bun install
bun run build                  # build the SPA into dist/
DEV_AUTH=1 bun run server      # serve app, API, SQLite, blobs, and /ws on :3001
```

For hot-reloading UI development alongside the backend:

```bash
DEV_AUTH=1 bun run server      # backend on :3001
bun run dev                    # Vite dev server on :5174 (proxies to :3001)
```

For production SSO, set `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, and `SITE_URL` (plus optional `ADMIN_EMAILS`, `AUTO_JOIN_DOMAINS`, `EXTERNAL_OIDC_*` for invited external collaborators alongside reusable `/join/<token>` guest magic links, `S3_*`/`R2_*`, `DATA_DIR`, and `PORT`).

```bash
bun run typecheck
bun run lint
bun run test
```

## Layout

| Path | Purpose |
|---|---|
| `src/` | React SPA, routes, canvas editor, and MCP tool implementations (`src/lib/server/mcp`) |
| `server/` | Hono + Node backend: SQLite, blobs, OIDC/dev auth, Hocuspocus sync, RPC, and MCP |
| `packages/doc/` | Shared Yjs document model |
| `packages/ui/` | Design tokens and base UI components |

## Licence

Licensed under [AGPL-3.0](LICENSE). Third-party notices are in [NOTICE](NOTICE). This project is a fork of Straye, which began as a fork of Pallo Canvas, also licensed under AGPL-3.0.

Contributions are welcome under the DCO: see [CONTRIBUTING.md](CONTRIBUTING.md). Please report vulnerabilities privately,
as described in [SECURITY.md](SECURITY.md).
