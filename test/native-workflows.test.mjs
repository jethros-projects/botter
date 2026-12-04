import test from 'node:test';
import assert from 'node:assert/strict';
import { createSkill, deleteSkill, listSkills, searchNative, updateSkill } from '../src/native-workflows.mjs';

function transport(respond) {
  const calls = [];
  return {
    calls,
    async resolveBot(botId, options) {
      calls.push({ botId, options });
      return { agentId: 'bot-1' };
    },
    async rpc(method, body, options) {
      calls.push({ method, body, options });
      return respond(method, body);
    },
  };
}

test('native search scopes results and preserves exact exclusive uint64 pagination', async () => {
  const client = transport(() => ({
    complete: true,
    messageMatches: [
      { agentId: 'bot-1', entryId: 'm1', seq: '18446744073709551614', snippet: 'release checklist', role: 'user', timestampMs: '1760000000012', raw: 'discarded' },
      { agentId: 'bot-1', entryId: 'm2', seq: '9007199254740993', snippet: 'release' },
    ],
  }));
  const signal = new AbortController().signal;
  const result = await searchNative(client, {
    botId: 'Release bot', query: 'release', limit: 2, beforeSeq: '18446744073709551615', signal, timeoutMs: 500,
  });
  assert.deepEqual(client.calls, [
    { botId: 'Release bot', options: { signal, timeoutMs: 500 } },
    { method: 'SearchGrokBotTranscripts', body: {
      agentId: 'bot-1', query: 'release', target: 'GROK_BOT_TRANSCRIPT_SEARCH_TARGET_MESSAGES', limit: 2,
      beforeSeq: '18446744073709551615',
    }, options: { signal, timeoutMs: 500 } },
  ]);
  assert.deepEqual(result, {
    botId: 'bot-1', target: 'messages', complete: true, continuation: null, nextBeforeSeq: '9007199254740993', files: [],
    messages: [
      { entryId: 'm1', seq: '18446744073709551614', role: 'user', snippet: 'release checklist', timestampMs: '1760000000012' },
      { entryId: 'm2', seq: '9007199254740993', role: null, snippet: 'release', timestampMs: null },
    ],
  });
});

test('native file search preserves result type and optional provider metadata', async () => {
  const client = transport(() => ({
    fileMatches: [{ agentId: 'bot-1', entryId: 'e1', fileName: 'report.pdf', ext: 'pdf', kind: 'attachment', timestampMs: 1760000000012, downloadUrl: 'discarded' }],
    continuation: 'opaque-token',
  }));
  const result = await searchNative(client, { botId: 'bot-1', query: 'report.pdf', target: 'files' });
  assert.deepEqual(client.calls[1].body, { agentId: 'bot-1', query: 'report.pdf', target: 'GROK_BOT_TRANSCRIPT_SEARCH_TARGET_FILES', limit: 20 });
  assert.deepEqual(result, {
    botId: 'bot-1', target: 'files', complete: false, continuation: 'opaque-token', nextBeforeSeq: null, messages: [],
    files: [{ entryId: 'e1', fileName: 'report.pdf', ext: 'pdf', mime: null, kind: 'attachment', timestampMs: '1760000000012', width: null, height: null }],
  });
});

test('native search rejects invalid requests before resolving a bot and rejects mismatched provider data', async () => {
  const client = transport(() => ({ messageMatches: [{ agentId: 'different-bot', entryId: 'private', seq: '9' }] }));
  const input = { botId: 'bot-1', query: 'report' };
  for (const changes of [{ query: ' ' }, { limit: 101 }, { target: 'unknown' }, { beforeSeq: '18446744073709551616' },
    { continuation: 'token' }, { target: 'files', beforeSeq: '10' }]) {
    await assert.rejects(searchNative(client, { ...input, ...changes }), { code: 'INVALID_ARGUMENT' });
  }
  assert.equal(client.calls.length, 0);
  await assert.rejects(searchNative(client, input), {
    code: 'OPERATION_FAILED', message: 'The provider returned an invalid search result scope.',
  });
  const nonExclusive = transport(() => ({ messageMatches: [{ agentId: 'bot-1', entryId: 'm1', seq: '10' }] }));
  await assert.rejects(searchNative(nonExclusive, { ...input, beforeSeq: '10' }), {
    code: 'OPERATION_FAILED', message: 'The provider returned an invalid search sequence.',
  });
});

test('skill mutations preserve expected values and project only skill fields', async () => {
  const content = '---\nname: audit-skill\n---\nRecord the result.\n';
  const skill = { name: 'audit-skill', content, updatedAtMs: '1760000000012', description: '', sourceUrl: 'private', added: { id: 'private' } };
  const client = transport((method) => {
    if (method === 'ListGrokBotAgentBotSkills') return { skills: [skill] };
    return { skill, marketplace: { privateConfig: 'private' } };
  });
  const input = { botId: 'bot-1', name: 'audit-skill', content };
  const projected = { name: 'audit-skill', description: '', content, updatedAtMs: '1760000000012', lastUsedAtMs: null };
  assert.deepEqual(await listSkills(client, { botId: 'bot-1' }), { botId: 'bot-1', skills: [projected] });
  assert.deepEqual(await createSkill(client, { ...input, description: '' }), { botId: 'bot-1', skill: projected });
  assert.deepEqual(await updateSkill(client, { ...input, expectedContent: content, expectedDescription: '' }), { botId: 'bot-1', skill: projected });
  assert.deepEqual(await deleteSkill(client, { botId: 'bot-1', name: 'audit-skill' }), { botId: 'bot-1', name: 'audit-skill' });
  assert.deepEqual(client.calls.filter(call => call.method).map(call => [call.method, call.body]), [
    ['ListGrokBotAgentBotSkills', { agentId: 'bot-1' }],
    ['AddGrokBotAgentSkill', { agentId: 'bot-1', name: 'audit-skill', content, description: '' }],
    ['UpdateGrokBotAgentSkill', { agentId: 'bot-1', name: 'audit-skill', content, expectedContent: content, expectedDescription: '' }],
    ['RemoveGrokBotAgentSkill', { agentId: 'bot-1', name: 'audit-skill' }],
  ]);
});

test('invalid and unsuccessful skill mutations avoid credential reads and write retries', async () => {
  const failed = new Error('uncertain result');
  const client = transport(() => { throw failed; });
  await assert.rejects(createSkill(client, { botId: 'bot-1', name: 'audit', content: ' ' }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(updateSkill(client, { botId: 'bot-1', name: 'audit', content: 'Instructions', expectedContent: 'Previous' }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(updateSkill(client, { botId: 'bot-1', name: 'audit', content: 'Instructions', expectedContent: null, expectedDescription: '' }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(deleteSkill(client, { botId: 'bot-1', name: '' }), { code: 'INVALID_ARGUMENT' });
  assert.equal(client.calls.length, 0);
  await assert.rejects(deleteSkill(client, { botId: 'bot-1', name: 'audit' }), error => error === failed);
  assert.equal(client.calls.filter(call => call.method).length, 1);
});
