# Contributing to Straye

Thanks for helping. A few things to know before you open a pull request.

## Developer Certificate of Origin

Straye uses the [Developer Certificate of Origin](https://developercertificate.org/) (DCO) instead of a CLA. By
signing off a commit you certify that you wrote it, or otherwise have the right to submit it under the project's
licence. Sign off every commit:

```bash
git commit -s -m "Explain what changed"
```

which adds a `Signed-off-by: Your Name <you@example.com>` line matching your git identity. Pull requests with
unsigned commits can't be merged; `git rebase --signoff main` fixes a branch.

## Licensing of contributions

Straye is AGPL-3.0 (LICENSE). Contributions are accepted under the AGPL-3.0.

## Working on the code

```bash
bun install
bun run typecheck && bun run typecheck:convex
bun run lint
bun run test
```

Use bun, not npm. Commit messages explain why the change is needed, not just what changed.
