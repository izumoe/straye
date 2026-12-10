# Security

Please note that this repo (Nollie) is a fork of Straye, and security vulnerabilities in this repository may OR may not affect the upstream project.
The original document continues below.

## Reporting a vulnerability

Please report vulnerabilities privately, not in a public issue. Use GitHub's private vulnerability reporting on this
repository (Security → Report a vulnerability). Include what you found, how to reproduce it, and what it lets an
attacker do.

We will acknowledge your report and keep you updated until it's fixed. Once a fix ships,
we're happy to credit you, unless you'd rather stay anonymous.

## Scope

- The hosted service at straye.dev and its subdomains.
- This repository's code, including self-hosted installs run from `deploy/selfhost`.

Out of scope: denial of service by volume, findings that need a compromised device or browser, missing security
headers with no demonstrated impact, and reports from automated scanners without a working proof of concept.

## Supported versions

Straye ships continuously from `main`. Fixes land there, and self-hosted installs pick them up by upgrading (see
deploy/selfhost/README.md).

## For self-hosters

- Keep the backend's admin key (`docker compose exec backend ./generate_admin_key.sh`) secret. It can read and change
  everything.
- The `straye_data` volume holds the database, uploads and secrets. Protect its backups like the database itself.
- Use `SIGNUP=invite` unless you mean to let anyone make an account.
