import assert from 'node:assert/strict';
import test from 'node:test';
import { getUsage, listChangelog, routineInventory } from '../src/observability.mjs';

const temporal = { agentId: 'test-bot', name: 'Alpha', harness: 'temporal' };
const box = { agentId: 'box-bot', name: 'Bravo', harness: 'box' };
const omitted = { agentId: 'omitted-bot', name: 'Charlie', harness: 'temporal' };

test('account routine inventory reconciles unavailable bots and legacy local and server IDs', async () => {
  const calls = [];
  const client = {
    listBots: async () => [temporal, box, omitted],
    rpc: async (method, body) => {
      calls.push({ method, body });
      if (method === 'ListGrokBotAccountAutomations') {
        return { agents: [{ agentId: temporal.agentId, readIndividually: true }, {
          agentId: box.agentId, readIndividually: true,
        }] };
      }
      assert.equal(method, 'ListGrokBotAgentAutomations');
      return { automations: [{ automationId: 'server-1', recordJson: JSON.stringify({
        id: 'local-1', name: 'Weekly', isEnabled: true, createdAt: 100, nextRunAt: 200,
        prompt: 'Private prompt', trigger: { type: 'webhook', secret: 'private synthetic marker' },
      }) }] };
    },
  };
  assert.deepEqual(await routineInventory(client, { timeZone: 'Europe/London' }), {
    scope: 'account',
    routines: [{
      botId: temporal.agentId, botName: temporal.name, routineId: 'local-1', automationId: 'server-1',
      name: 'Weekly', isEnabled: true, createdAtMs: '100', nextRunAtMs: '200', triggerType: 'webhook',
    }],
    unavailableBots: [{ botId: box.agentId, botName: box.name }, { botId: omitted.agentId, botName: omitted.name }],
  });
  assert.deepEqual(calls, [
    { method: 'ListGrokBotAccountAutomations', body: {
      agentIds: [temporal.agentId, box.agentId, omitted.agentId], timeZone: 'Europe/London',
    } },
    { method: 'ListGrokBotAgentAutomations', body: { agentId: temporal.agentId, timeZone: 'Europe/London' } },
  ]);
});

test('single-bot routine inventory projects only routine details from the verified runtime', async () => {
  const client = {
    resolveBot: async () => temporal,
    async rpc(method, body) {
      assert.equal(method, 'ListGrokBotAgentRoutines');
      assert.deepEqual(body, { agentId: temporal.agentId });
      return { routines: [{
        automationId: 'server-1', routineId: 'local-1', name: 'Weekly',
        createdAtMs: '100', triggerDescription: 'When an HTTP request arrives',
        viewerPermissions: { allowedActions: ['GROK_BOT_AUTOMATION_ACTION_VIEW'] },
        recordJson: 'private', triggerPresentationJson: 'private', runAsDisplayName: 'private',
      }], listenerChannels: [{ name: 'private' }] };
    },
  };
  assert.deepEqual(await routineInventory(client, { botId: 'Alpha' }), {
    scope: 'bot', unavailableBots: [], routines: [{
      botId: temporal.agentId, botName: temporal.name, routineId: 'local-1', automationId: 'server-1',
      name: 'Weekly', isEnabled: false, createdAtMs: '100', nextRunAtMs: null, schedule: '',
      triggerDescription: 'When an HTTP request arrives', allowedActions: ['GROK_BOT_AUTOMATION_ACTION_VIEW'],
    }],
  });
  const unsupported = { resolveBot: async () => box, rpc: () => assert.fail('must stay offline') };
  assert.deepEqual(await routineInventory(unsupported, { botId: box.agentId }), {
    scope: 'bot', routines: [], unavailableBots: [{ botId: box.agentId, botName: box.name }],
  });
});

test('personal usage projects only the verified weekly buckets and retains exact timestamps', async () => {
  const client = {
    rpc: async (method, body, options) => {
      assert.equal(method, 'GetGrokBotUsageBreakdown');
      assert.deepEqual(body, {});
      assert.equal(options.service, 'DashboardService');
      return {
        billedCents: { private: true },
        billingCyclePpm: { private: true },
        weeklyLimitPpm: {
          periodStartMs: '10000000000000000', periodEndMs: '10000000000001000',
          bySource: [{ dayMs: '10000000000000000', source: 'GROK_BOT_USAGE_SOURCE_CHAT', ppm: 350, private: true }],
          byBot: [{ dayMs: 120, botId: temporal.agentId, ppm: 350, private: true }],
        },
      };
    },
  };
  assert.deepEqual(await getUsage(client), {
    weeklyLimit: {
      periodStartMs: '10000000000000000', periodEndMs: '10000000000001000',
      bySource: [{ dayMs: '10000000000000000', source: 'GROK_BOT_USAGE_SOURCE_CHAT', ppm: 350 }],
      byBot: [{ dayMs: '120', botId: temporal.agentId, ppm: 350 }],
    },
  });
  assert.deepEqual(await getUsage({ rpc: async () => ({}) }), { weeklyLimit: null });
});

test('product changelog accepts an opaque next-page token and drops undocumented fields', async () => {
  const calls = [];
  const client = {
    async rpc(method, body) {
      assert.equal(method, 'ListPublicGrokBotChangelog');
      calls.push(body);
      return {
        entries: [{
          platform: 'all', version: body.pageToken ? '1.6.0' : '1.7.0', title: 'Changes',
          releasedOn: '2026-12-02', items: [{ description: 'Improved navigation', private: true }],
          private: true,
        }],
        ...(body.pageToken ? {} : { nextPageToken: 'opaque-page' }),
      };
    },
  };
  const first = await listChangelog(client, { pageSize: 2 });
  const second = await listChangelog(client, { pageSize: 2, pageToken: first.nextPageToken });
  assert.deepEqual(calls, [{ pageSize: 2 }, { pageSize: 2, pageToken: 'opaque-page' }]);
  assert.equal(second.nextPageToken, null);
  assert.deepEqual(first.entries[0], {
    platform: 'all', version: '1.7.0', title: 'Changes', releasedOn: '2026-12-02', includes: [],
    items: [{ changeId: '', surface: '', minVersion: '', kind: '', plan: '', description: 'Improved navigation' }],
  });
  assert.equal(second.entries[0].version, '1.6.0');
});

test('invalid observability options and an empty roster avoid dispatch', async () => {
  const offline = { listBots: async () => [], rpc: () => assert.fail('must stay offline') };
  assert.deepEqual(await routineInventory(offline), { scope: 'account', routines: [], unavailableBots: [] });
  await assert.rejects(routineInventory(offline, { timeZone: 'not-a-time-zone' }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(listChangelog(offline, { pageSize: 51 }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(listChangelog(offline, { pageToken: '' }), { code: 'INVALID_ARGUMENT' });
});
