# Verify the packed CLI and SDK against a live account

The normal test suite is offline. This optional check packs the current source, installs that exact tarball privately, and tests the installed `createClient` API and `botter` executable against your Grok Bot account.

Use Node.js 22.23.4+, 24.22.1+, or 26.12.1+ within those release lines and an existing working login. Review [the live verification scope](../CONTRIBUTING.md#opt-in-live-verification) first.

## Recorded workflow run

On December 3, 2026, a privately packed `0.8.1-next.1` checkout using the
Grok Bot desktop `1.7.0` client header passed all 31 workflow harness steps.
The installed CLI and root SDK each found two seeded messages, confirmed an
exclusive `beforeSeq` cursor, and found the seeded attachment by filename.
Both also completed the skill lifecycle with a conditional update, verified
the SHA-256 of a downloaded knowledge file, matched the disposable routine
in account and per-bot inventory, read personal weekly use, and paginated
two changelog pages.

Separate readbacks confirmed removal of the disposable bot, routine, and
skills, and absence of the persistent knowledge files from their catalog.
One 66-byte conversation attachment may remain in storage. The routine
test was scoped to creation, disable, enable, and deletion.

The archive SHA-256 was
`cd1e9d89ad010f7c30333535c64e60587b062f78b91ebb8c3b72d4c89abbfa12`.
The installed payload matched its initial hash at cleanup. This evidence
applies to the exact private archive packed before this documentation update
and to the account and request forms exercised.

## Historical baseline

On October 19, 2026, a privately packed **0.8.1** build passed all 15 steps of
this harness against a real account. Checks covered SDK and installed-CLI
authentication, discovery, history, search, correlated messaging, watching and
cancellation, and a byte-identical 66-byte file upload/download. The exact
installed payload stayed unchanged throughout the run.

The disposable bot was deleted and its absence verified. One 66-byte
conversation attachment from this earlier run may remain in storage.

The scoped **0.8.1-next.0** preview used different package metadata and release
files. Its runtime files were compared with that baseline. The recorded live
evidence stayed scoped to the earlier private artifact and the request forms
exercised.

## Run a new check

```sh
npm ci --ignore-scripts
npm run check
BOTTER_E2E_CONFIRM=1 npm run test:live
```

Without `BOTTER_E2E_CONFIRM=1`, the script exits before reading credentials, making requests, or creating fixtures.

To also exercise routine management on the disposable bot, run:

```sh
BOTTER_E2E_CONFIRM=1 BOTTER_E2E_ROUTINES=1 npm run test:live
```

To exercise native search, skills, persistent knowledge files, routine
inventory, weekly usage, and changelog pagination through both the packed
SDK and installed CLI, run:

```sh
BOTTER_E2E_CONFIRM=1 BOTTER_E2E_WORKFLOWS=1 npm run test:live
```

This mode includes the disposable webhook routine test and has a ten-minute
deadline. Skill and knowledge checks create and delete fixtures and confirm
absence with separate reads.

## Scope

The script creates exactly one labeled, disposable temporal bot. Setup and deletion use the installed CLI because bot administration is a provider-specific command. Application checks use the packed root SDK directly:

- Authentication metadata and bot discovery; bounded history and search.
- One tiny synthetic file upload, byte-identical download, and attachment reference readback.
- One labeled SDK message with a correlated public reply and persisted history/search readback.
- A live transcript subscription, observation of the fixture, and explicit cancellation.
- One labeled CLI message with a correlated reply and history/search readback, a download, and a three-second watch.
- Idempotent SDK close, deletion of the exact disposable bot, and roster verification of its absence.

With either `BOTTER_E2E_ROUTINES=1` or `BOTTER_E2E_WORKFLOWS=1`, the installed CLI also creates a webhook routine through the disposable bot, disables and re-enables it, then deletes it. A separate catalog read verifies each change. The test exercises routine management without provisioning a webhook key or triggering a run. Primary-bot selection, account settings, and existing bots stay outside the fixture scope. Writes are not automatically retried. A public reply can be a progress update; the check makes no claim that background work completed.

SDK calls and reply waits have bounded deadlines. The run has a six-minute deadline, extended to eight minutes with routine checks or ten minutes with the full workflow checks. Cancellation still attempts fixture cleanup with its own deadline.

## Evidence and cleanup

The script creates a private directory under `work/e2e/`. It saves the tarball, installed package, synthetic files, a mode-0600 fixture journal, and a metadata report. The journal is synced before creating the bot, uploading the file, or dispatching a message; it records exact fixture IDs and references for reconciliation. It contains no credentials or private conversation bodies. `work/` is excluded from Git and package releases.

Stdout contains only step statuses, durations, counts, content hashes, and cleanup metadata. The report records the exact tarball SHA-256 and a deterministic hash of its installed source files. Keep reports separate from packaged source so the tested package remains unchanged.

The report records verified deletion of persistent knowledge-file fixtures
through their own delete operation. The conversation attachment uses a
separate storage path. For that upload, the report states the possible
retention count and size and records `uploadDeletionVerified: false`. The
private journal records its exact path for reconciliation.

If the process is interrupted before cleanup, inspect its private journal and run only exact fixture cleanup:

```sh
BOTTER_E2E_CONFIRM=1 npm run test:live -- --cleanup work/e2e/RUN_ID/journal.json
```

Cleanup checks the recorded UUID and fixture name before deletion, then verifies absence. If the journal records a routine creation attempt, cleanup checks the fixture bot's catalog for that routine before deleting the bot. The report records routine, skill, and knowledge-file deletion separately from bot cleanup. Cleanup never recreates a bot or resends a message. A failed cleanup remains explicit in the journal and report; do not remove an unrelated resource to make a check pass.
