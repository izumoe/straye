# Self-hosting Straye

Straye runs on one machine with Docker: the Convex backend (SQLite and uploads in a volume), Caddy in front with TLS,
and optional Chromium (screenshots, exports, thumbnails) and a mail catcher.

```
browser ──► Caddy ─┬─ APP_HOST    the app (static files, built by setup)
                   ├─ SYNC_HOST   backend :3210  queries, mutations, live sync (websocket)
                   └─ API_HOST    backend :3211  sign-in, uploads, assets, MCP
backend ──► chromium :9222 (optional), SMTP (optional)
setup   ──► one-shot: deploys the functions, sets the backend's env, builds the app
```

## Requirements

- Docker with the compose plugin (`docker compose version`).
- 2 GB of memory, more with Chromium.
- For a real install: three DNS names pointing at the machine (say `straye.example.com`, `sync.straye.example.com`
  and `api.straye.example.com`), with ports 80 and 443 open so Caddy can get certificates.

## Install

```bash
git clone https://github.com/Pallo-Studio/straye.git
cd straye/deploy/selfhost
cp .env.example .env     # set APP_HOST, SYNC_HOST, API_HOST and ADMIN_EMAILS
docker compose up -d     # add --profile chromium and --profile mail to run those too
docker compose logs -f setup
```

The first `up` builds the setup image (a few minutes), then setup deploys the functions and builds the app. When it
prints `straye setup: done`, open APP_HOST:

1. Go to `/setup` and enter an address from ADMIN_EMAILS. A setup link is emailed to it (or printed to
   `docker compose logs backend` when no email is set up).
2. Open the link, choose a name and a password: you're the workspace's admin.
3. Invite the rest of your team from Settings. With `SIGNUP=invite` (the default) only invited people can make an
   account; `SIGNUP=open` lets anyone sign up.

To try it on your own machine without DNS or TLS, use the localhost block in `.env.example`
(`http://localhost:8080`; browsers resolve `*.localhost` to the machine).

## Configuration

Everything is in `.env`; run `docker compose up -d` again after changing it, and setup applies it. The options:

| Variable | What it does |
|---|---|
| `APP_HOST`, `SYNC_HOST`, `API_HOST` | The three public host names. `SCHEME` (default `https`) and `PUBLIC_PORT` (like `:8080`) complete the URLs. |
| `ADMIN_EMAILS` | Who may bootstrap at `/setup`, comma separated. |
| `SIGNUP` | `invite` (default) or `open`. |
| `SMTP_URL`, `EMAIL_FROM` | Email for invites, confirmations and password resets: `smtp://user:pass@host:587`. `smtp://mail:1025` with `--profile mail` catches everything at http://127.0.0.1:8025. |
| `CHROMIUM_URL` | `http://chromium:9222` with `--profile chromium`: agent screenshots, exports and server-drawn thumbnails. |
| `R2_BUCKET`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Keep uploads in an S3-compatible bucket instead of the backend's volume. `ASSET_ORIGIN` serves them from the bucket's public domain. |
| `PASSKEY_RP_ID` | The passkey domain, when it should cover more than APP_HOST (see ENV.md). |
| `HTTP_PORT`, `HTTPS_PORT` | Caddy's ports (80 and 443). |
| `CONVEX_BACKEND_TAG` | Pin the backend image to a release instead of `latest`. |

Setup makes Straye's own secrets (session signing, room passes) once and keeps them in the backend's volume, next to
the backend's instance secret. ENV.md describes every variable the backend reads.

## Agents (MCP)

Agents connect to `<API_URL>/mcp`, signed in with a Straye account (OAuth) or an access key made in Settings. The
`straye mcp` command (packages/cli) runs the tools on the agent's own machine against this server: set `STRAYE_URL`
to the API URL. Tools that draw need `CHROMIUM_URL`.

## Operating it

- **Upgrade:** `git pull && docker compose up -d --build`. Setup deploys the new functions and rebuilds the app.
- **Backups:** everything is in the `straye_data` volume (the SQLite database, uploads and secrets). Stop the backend
  and copy it, for example
  `docker compose stop backend && docker run --rm -v straye_data:/data -v "$PWD":/out alpine tar czf /out/straye-data.tgz -C /data . && docker compose start backend`.
- **Logs:** `docker compose logs -f backend`. Function logs, and email links when no SMTP is set, show up here.
- **The Convex dashboard:** get an admin key with `docker compose exec backend ./generate_admin_key.sh` and run the
  dashboard image (`ghcr.io/convex/convex-dashboard`) against `SYNC_URL`, or use `bunx convex` with
  `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY`. Keep the admin key secret: it can read and change
  everything.

## How it fits together

- Inside the compose network the three host names lead to Caddy (network aliases), so the backend reaches its own
  public URLs the way browsers do. Better Auth checks sign-in tokens by fetching its keys from API_URL.
- The app is static: setup bakes SYNC_URL and API_URL into the build, so changing a host name needs a new `up`.
- Share links (`/f/<slug>`) open the file, but without the link preview (Open Graph tags) the hosted app's edge
  function adds.
