<h1 align="center">botter</h1>
<p align="center"><strong>Your Grok Bot. Your app. Your terminal.</strong></p>
<p align="center">A typed Node.js SDK and CLI for Grok Bot.</p>
<p align="center">
  <a href="https://github.com/jethros-projects/botter/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-314f40?style=flat-square"></a>
  <a href="https://nodejs.org"><img alt="Security-patched Node.js 22, 24, or 26" src="https://img.shields.io/badge/Node.js-22%20%7C%2024%20%7C%2026-314f40?style=flat-square"></a>
  <a href="https://github.com/jethros-projects/botter/blob/main/docs/SDK.md"><img alt="Typed SDK" src="https://img.shields.io/badge/SDK-typed-314f40?style=flat-square"></a>
</p>
<p align="center">
  <a href="https://github.com/jethros-projects/botter/blob/main/docs/SDK.md">SDK</a> ·
  <a href="https://github.com/jethros-projects/botter/blob/main/docs/commands.md">CLI reference</a> ·
  <a href="https://github.com/jethros-projects/botter/blob/main/docs/agents.md">For agents</a> ·
  <a href="https://github.com/jethros-projects/botter/blob/main/CONTRIBUTING.md">Contributing</a>
</p>

[![Botter command overview in a terminal](https://raw.githubusercontent.com/jethros-projects/botter/v0.8.1-next.0/docs/assets/botter-terminal.jpg)](https://github.com/jethros-projects/botter/blob/main/docs/commands.md)
<p align="center"><sub>Actual <code>botter --help</code> output. No account data.</sub></p>

Give your Grok Bot a task. Follow the conversation from a script. Build a desktop client, dashboard, or local assistant around the same typed API. One package provides the SDK and the CLI built on it.

### Installation

Requires **Node.js 22.23.4+, 24.22.1+, or 26.12.1+** within those release lines and an account with **Grok Bot access**. Upgrade Node.js itself for the [October 2026 security fixes](https://github.com/jethros-projects/botter/blob/main/docs/security-2026-10.md), then install the preview from npm:

```sh
npm install --global @jethros-projects/botter@next --ignore-scripts

botter --help
```

For an application, run `npm install @jethros-projects/botter@next --ignore-scripts`. The package is `@jethros-projects/botter`; the command is `botter`. TypeScript declarations are included. No build step.

To try the current checkout, run `node bin/botter.mjs help --all` from the repo root. The npm preview and the source checkout can expose different commands between releases.

### Start a conversation

```sh
botter login
botter auth-status
botter list
botter history BOT --limit 10
botter send BOT --text "Review the release checklist and report blockers." --wait 30
```

Replace `BOT` with a temporal bot's `agentId` from `list`; the SDK calls it `botId`. Sign-in opens the official Cursor login flow used by the native service. An existing login can be checked with `botter auth-status`.

### Build your own client

```ts
import { createClient } from '@jethros-projects/botter';

const bot = createClient();

try {
  const botId = 'BOT_ID'; // A temporal bot's ID from await bot.listBots().
  const sent = await bot.send({
    botId,
    text: 'Review the release checklist and report blockers.',
  });
  const page = await bot.history({ botId, limit: 20 });

  console.log(sent.messageId, page.messages);
} finally {
  await bot.close();
}
```

The root SDK covers conversations, native search, bot skills, persistent reference files, routine inventory, personal weekly usage, and changelog pagination. It provides typed inputs, cancellation, bounded subscriptions, and structured errors. Keep it in a trusted Node host or backend for desktop, browser, and mobile clients. See the [SDK guide](https://github.com/jethros-projects/botter/blob/main/docs/SDK.md) for streaming and credential ownership.

### Messages, files, and automation

```sh
botter send BOT --text "Suggest three next steps from these notes." --attach ./notes.txt --wait 30
botter watch BOT --duration 30
botter search-native BOT --query "next steps"
botter skills BOT
botter knowledge-files BOT
botter routine-inventory
```

Supply your own `./notes.txt` before running the attachment example. Transfers support files up to **5 MiB**, using single-PUT uploads and verified store downloads. Sends return acceptance by default; a correlated reply can be a progress update. Writes are never automatically retried.

Botter also manages reusable skills and persistent bot reference files. Bot administration, rooms, handoffs, routines, connected tools, and native audio have specialist commands or advanced APIs. Start with `botter help --all`, `botter api --help`, or `botter gateway-api --help`. The [support manifest](https://github.com/jethros-projects/botter/blob/main/schema/verified-support.json) defines the executable scope; reference schemas contain additional interfaces that are unavailable through managed operations.

### For agents

Use `botter --help` to discover commands and `botter help COMMAND` for exact arguments. Commands return JSON; watches and API streams return NDJSON. Discover target IDs, bound watches with `--duration`, and keep the message ID when reconciling an uncertain send. The [agent runbook](https://github.com/jethros-projects/botter/blob/main/docs/agents.md) covers search, skills, file handling, routine inventory, and recovery. This checkout also includes a [Botter skill for Codex](https://github.com/jethros-projects/botter/blob/main/.agents/skills/botter/SKILL.md). For contributor guidance, see [AGENTS.md](https://github.com/jethros-projects/botter/blob/main/AGENTS.md).

### Access and status

Botter is an **independent, unofficial project** using native Grok Bot interfaces. It is not affiliated with or endorsed by the service providers. Access depends on your account and the upstream service; signing in does not establish that every operation is available.

The `next` channel is a public preview. The live verification record identifies the exact packages and workflows exercised against a real account, including a December 3 run through the SDK and installed CLI. See [API coverage](https://github.com/jethros-projects/botter/blob/main/API-COVERAGE.md), [live verification](https://github.com/jethros-projects/botter/blob/main/docs/live-verification.md), and the [release guide](https://github.com/jethros-projects/botter/blob/main/docs/releasing.md).

### Documentation

| Guide | Start here for |
| --- | --- |
| [SDK](https://github.com/jethros-projects/botter/blob/main/docs/SDK.md) | Typed APIs, subscriptions, authentication, and errors |
| [CLI reference](https://github.com/jethros-projects/botter/blob/main/docs/commands.md) | Commands, flags, and input formats |
| [For agents](https://github.com/jethros-projects/botter/blob/main/docs/agents.md) | Bounded workflows and machine output |
| [API coverage](https://github.com/jethros-projects/botter/blob/main/API-COVERAGE.md) | Supported operations and service restrictions |
| [Architecture](https://github.com/jethros-projects/botter/blob/main/docs/architecture.md) | Module boundaries and implementation map |

### Contributing

```sh
npm ci --ignore-scripts
npm run check
```

Verification runs offline: regressions, support checks, strict types, and a consumer of the packed npm package. Read [Contributing](https://github.com/jethros-projects/botter/blob/main/CONTRIBUTING.md) before opening a pull request and [Security](https://github.com/jethros-projects/botter/blob/main/SECURITY.md) for private reports.

---

[MIT](https://github.com/jethros-projects/botter/blob/main/LICENSE) · Built by [Jethro](https://github.com/jethros-projects) and contributors.
