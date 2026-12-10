# Nollie

> This is a fork of Straye (which began as a fork of Pallo Canvas), reworked to run as a standalone self-hosted Node.js + SQLite + Hocuspocus app without Convex.

An open-source design canvas for product teams and the agents working with them. Nollie draws real HTML and CSS on an
infinite canvas, with live multiplayer, and has an MCP server so coding agents can read and write designs.

- **Canvas:** flex and grid layout, components and team libraries, breakpoints, prototyping, tokens with light and
  dark values, the pen tool and booleans, shader and video fills, Rive and Spline embeds, and Figma paste.
- **Export:** PNG, JPG, WebP, SVG and PDF, plus code (JSX with Tailwind, or HTML with SEO semantics).
- **Agents:** 61 MCP tools over Streamable HTTP, authenticated with an access key.
- **Teams:** workspaces with admin, editor, viewer and guest roles. Agencies get client workspaces.

## Develop

Requires [Node.js](https://nodejs.org) (24+, with `node:sqlite`) and [bun](https://bun.sh) (for installing dependencies and running the Vite dev server).

```bash
bun install
bun run build                                    # builds the SPA into dist/
DEV_AUTH=1 bun run server                        # starts the server on http://localhost:3001 (and ws://.../ws)
```

For hot-reloading UI development alongside the server:

```bash
DEV_AUTH=1 bun run server                        # API, SQLite, blobs, and Hocuspocus on :3001
bun run dev                                      # Vite dev server on http://localhost:5174 (proxies to :3001)
```

For SSO in production, set `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, and `SITE_URL` (plus optional `ADMIN_EMAILS`, `S3_*`/`R2_*`, `DATA_DIR`, and `PORT`).

```bash
bun run typecheck
bun run lint
bun run test
```

## Layout

| Path | What's there |
|---|---|
| `src/` | The app: routes, the editor, and the MCP tool implementations (`src/lib/server/mcp`) |
| `server/` | Standalone Node/Hono backend: SQLite, blobs, OIDC/dev auth, Hocuspocus sync, RPC, and MCP |
| `packages/doc` | The document model (Yjs) shared by the editor, the backend and the MCP tools |
| `packages/ui` | UI components |

## Licence

Licensed under [AGPL-3.0](LICENSE). Third-party notices are in [NOTICE](NOTICE). This project is a fork of Straye, which began as a fork of Pallo Canvas.

Contributions are welcome under the DCO: see [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately,
as described in [SECURITY.md](SECURITY.md).
