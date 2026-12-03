# API coverage

The [support manifest](schema/verified-support.json) defines Botter’s
executable methods, commands, scopes, and request restrictions. The
December 3, 2026 allowlist contains **83 backend methods** and **21 computer
gateway methods**. Reference schemas describe additional discovered
interfaces.

```sh
botter capabilities
botter api list
botter api schema GrokBotService.SendGrokBotUserMessage --recursive
botter gateway-api list
```

Unsupported operations fail before credentials, request files, or network access. JSON and named field inputs share schema normalization and support restrictions. Alternate field spellings and numeric enum aliases cannot bypass those restrictions. The implementation preserves 64-bit integer precision and never automatically retries writes.

## Supported scope

The manifest carries account-specific evidence for these request forms.
The [December workflow run](docs/live-verification.md#recorded-workflow-run)
records the packed CLI and SDK checks.

| Area | Scope and constraints |
| --- | --- |
| Conversations | Text and attachment sends, acknowledgements, correlated text/widget replies, persisted history, native message and filename search, bounded history search, thread reconstruction, updates, live watch, and cancellation of an active run. |
| Conversation attachments | Single-PUT upload and download of verified storage paths up to 5 MiB. Downloads protect existing files unless overwrite is explicitly requested. |
| Knowledge files | Signed upload, list, resolve, download and delete for persistent bot reference files, up to 5 MiB. |
| Skills | List, create, update and delete bot skills. Conditional updates compare both current content and description. |
| Bots | Temporal bot creation, profile updates, deletion, primary-bot changes, pinned settings, read/unread state, and notification state. |
| Rooms | Nonempty rooms containing bots. Human membership and empty membership are unsupported. |
| Handoffs | Bot-to-bot handoff with correlated receipt. |
| Routines | Account and detailed per-bot inventory, webhook creation through a bot, enable/disable, deletion, private webhook key files, and webhook execution. |
| Usage and releases | Personal weekly usage breakdown and paginated native changelog. |
| Connected tools | Native MCP catalog and execution transport. Each third-party tool retains its own permissions, inputs, and side effects; the transport check does not certify every tool. |
| Audio | Native transcription, speech generation, and HTTP/2 streaming speech-to-text through the enabled API methods. Prior live checks used synthetic English audio; other languages, voices, and formats are not implied. |

`send --wait` waits for a public reply correlated with the sent message. A progress reply can satisfy that condition before background work finishes. Structured widget and media replies remain available in JSON even when they have no text.

Native search scopes requests to a bot. Message search takes an exclusive
`beforeSeq` cursor. The usage endpoint exposes the caller’s personal weekly
breakdown. Per-bot routine detail is verified for temporal bots. Consult
command help and the manifest for the exact fields and request constraints.

## Unsupported interfaces

Public REST and the browser relay are unavailable in the executable CLI. Prior authenticated probes did not establish usable access. Offline reference discovery does not enable either transport.

Unverified task, todo, subagent, secret, and email controls, arbitrary resources, empty outlines, draft/computer actions, direct routine runs, and box-only routine or upload paths are excluded. No flag bypasses the allowlist. Native gateway pagination or request variants that lack verified traversal remain restricted.

Authentication commands handle the local credential lifecycle. The primary
SDK and CLI share the executable support policy. Native transports and
helpers are available from
`@jethros-projects/botter/advanced` and the legacy
`@jethros-projects/botter/core` entrypoint. Use the managed SDK or CLI for the
documented lifecycle and support checks.

## Refresh the backend reference

The backend catalog records the bundled RPC descriptors and archive hashes from
Grok Bot desktop 1.7.0. To regenerate it from an installed macOS app:

```sh
node scripts/generate-api-schema.mjs --desktop '/Applications/Grok Bot.app'
```

The gateway and web relay have their own recorded sources and dates. Newly
discovered backend methods and request variants require separate verification
before they can be enabled. The obsolete `AvailableModels.byokEnabled` request
field is absent from the current desktop schema.

## What verification means

```sh
npm test
npm run coverage:api
```

The regression suite uses offline fixtures. The coverage check verifies that unsupported reference methods are blocked before accessing credentials or the network, and that CLI commands and API listings agree with the manifest.

These checks do not make live requests or establish that an account still has access. The manifest's historical live verification establishes only the recorded method, transport, request form, and account context. It does not imply that every field, permission combination, or future service version works. Historical evidence metadata may refer to private local recordings that are not distributed with the package.

When extending support, record the tested scope and enforce its restrictions. Expand the manifest only when the added behavior has meaningful evidence; never infer support from schema size or a successful transport handshake alone.
