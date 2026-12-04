# Contributor guide

Keep Botter small, typed, and easy to follow. This file guides work on the
repository. For operating Botter, use the [repo skill](https://github.com/jethros-projects/botter/blob/main/.agents/skills/botter/SKILL.md)
and the [agent runbook](docs/agents.md).

## Start here

- Read [the SDK guide](docs/SDK.md) for the public contract and examples.
- Read [the architecture map](docs/architecture.md) before changing module boundaries.
- Read [Contributing](CONTRIBUTING.md) for development and verification.
- Use a security-patched Node.js release: 22.23.4+, 24.22.1+, or 26.12.1+
  within those release lines. CI checks all three minimum versions.
- Keep the dependency-free runtime gate first in every public SDK entrypoint
  and before CLI startup. See [the October security update](docs/security-2026-10.md).

```sh
npm ci --ignore-scripts
npm run check
```

There is no build step. Checks run offline regression tests, API coverage,
strict TypeScript consumers against a packed package, and installation smoke checks.

## Module boundaries

- `src/index.mjs` is the small public entrypoint; `src/sdk.mjs` owns orchestration.
- `src/index.d.ts` defines canonical SDK inputs, results, errors, and subscriptions.
- `src/sdk-errors.mjs` maps transport failures to stable, safe SDK errors.
- CLI modules parse arguments, handle stdin and signals, render results, and set exits.
- Keep send, history, search, watch, and file-transfer behavior in the SDK.
- `src/advanced.mjs` exposes explicit native helpers and transports.
- Keep advanced declarations aligned; `src/core.mjs` preserves legacy imports.
- `schema/verified-support.json` enforces support; reference schemas do not prove it.

## Verify changes

Use fake transports and temporary files for focused offline regression tests.
Check typed exports and runnable examples when changing the public API.
Preserve credential storage compatibility and exact sequence cursor precision.
For live checks, follow [opt-in live verification](CONTRIBUTING.md#opt-in-live-verification).

## Protect release privacy

Use synthetic identities and account data in tests and documentation. Never add
personal filesystem paths, credentials, callback URLs, or raw live responses to
tracked files or package contents. Terminal screenshots must use actual offline
help output. Keep historical live evidence distinct from verification of the
current release archive.

Maintainers must use [the release guide](docs/releasing.md) for repository-local
Git identity, pre-push hooks, and guarded publication. The release privacy check
is separate from ordinary contributor tests. Publish from a source directory
through the reviewed publisher; passing a tarball path can expose its source
path in public npm metadata.
