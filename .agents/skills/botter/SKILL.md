---
name: botter
description: Use Botter to work with an authorized Grok Bot account through the CLI or Node.js SDK. Use for Botter conversations, search, bot skills, reference files, routine inventory, usage, or release notes.
---

# Botter

Use the [agent runbook](../../../docs/agents.md) for workflow examples, the
[CLI reference](../../../docs/commands.md) for exact flags, and the
[SDK guide](../../../docs/SDK.md) for application code. Read the guide relevant
to the task.

- For this checkout, use `node bin/botter.mjs` from the repository root or a
  private installation of its package. Check `help COMMAND` before assuming
  an installed npm preview has a command from this checkout.
- Resolve the target through `list` and use its `agentId` as the CLI target or
  SDK `botId`. For native search, scope to one bot and keep `nextBeforeSeq`
  as a decimal string when paging through message results.
- Use `skills` to read current content and descriptions. When updating from a
  previously read copy, supply both expected fields so a stale edit fails.
- Use `knowledge-files` for persistent bot reference files. Download by the
  exact returned path and delete by the exact returned name. Use transcript
  attachment commands for files shared in a conversation.
- Use `routine-inventory` for the account, or pass a bot for trigger and
  permission details. Treat a bot listed as unavailable as an incomplete read.
- Keep writes within the user's authorized scope. After an uncertain send,
  reconcile the original message ID with `send-status` and history before
  issuing another write. Verify other mutations with a separate read.
- Use `api list` to discover executable RPCs. The
  [support manifest](../../../schema/verified-support.json) defines the
  verified inputs. Keep login and storage credentials out of output.
