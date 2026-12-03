import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listArtifacts } from '../src/attachments.mjs';
import {
  deleteKnowledgeFile, downloadKnowledgeFile, listKnowledgeFiles, uploadKnowledgeFile,
} from '../src/knowledge-files.mjs';

const botId = 'test-agent';
const name = 'reference.txt';
const key = 'bot-storage/agents/test-agent/knowledge/opaque-file-key';
const bytes = Buffer.from('hello');
const hash = createHash('sha256').update(bytes).digest('hex');
const future = String(Date.now() + 3_600_000);
const rawFile = { name, path: key, sizeBytes: '5', contentType: 'text/plain', updatedAtMs: '123' };
const file = { ...rawFile, sizeBytes: 5 };
const target = {
  finalName: name, uploadToken: 'fixture-token', url: 'https://storage.example/upload?signature=private',
  headers: { 'content-type': 'text/plain', 'content-length': '5' }, expiresAtMs: future,
};
const read = {
  path: key, outcome: 'GROK_BOT_ATTACHMENT_READ_OUTCOME_STORE', url: 'https://storage.example/download?signature=private',
  sizeBytes: '5', contentType: 'text/plain', expiresAtMs: future,
};

async function sandbox(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'botter-knowledge-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function mockClient(handlers = {}) {
  const calls = [];
  return {
    calls,
    async resolveBot(query) {
      calls.push(['resolveBot', query]);
      assert.equal(query, botId);
      return { agentId: botId };
    },
    async rpc(method, body) {
      calls.push([method, body]);
      assert(Object.hasOwn(handlers, method), 'Unexpected RPC ' + method);
      const handler = handlers[method];
      return typeof handler === 'function' ? handler(body) : handler;
    },
  };
}

test('persistent knowledge files round-trip exact bytes through signed storage and preserve opaque keys', async t => {
  const directory = await sandbox(t);
  const source = path.join(directory, 'input.bin');
  const output = path.join(directory, 'output.txt');
  await writeFile(source, bytes);
  let present = false;
  let uploadedBytes;
  const client = mockClient({
    BeginGrokBotAgentFileUpload(body) {
      assert.deepEqual(body, { agentId: botId, fileName: name, sizeBytes: '5', sha256Hex: hash, contentType: 'text/plain' });
      return target;
    },
    FinishGrokBotAgentFileUpload(body) {
      assert.deepEqual(body, { agentId: botId, uploadToken: 'fixture-token' });
      present = true;
      return { file: rawFile };
    },
    ListGrokBotAgentFiles(body) {
      assert.deepEqual(body, { agentId: botId, pageToken: '' });
      return present ? { files: [rawFile], totalBytes: '5', canEdit: true } : {};
    },
    ResolveGrokBotAgentFileReads(body) {
      assert.deepEqual(body, { agentId: botId, store: 'GROK_BOT_AGENT_FILE_STORE_BOT', paths: [key] });
      return { reads: [read] };
    },
    DeleteGrokBotAgentFile(body) {
      assert.deepEqual(body, { agentId: botId, name });
      present = false;
      return {};
    },
  });
  const fetchImpl = async (url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    const headers = new Headers(options.headers);
    assert.equal(headers.has('authorization'), false);
    assert.equal(headers.has('cookie'), false);
    if (options.method === 'PUT') {
      assert.equal(url, target.url);
      uploadedBytes = Buffer.from(options.body);
      return new Response(null, { status: 204 });
    }
    assert.equal(url, read.url);
    return new Response(uploadedBytes, { headers: { 'content-length': '5' } });
  };

  assert.deepEqual(await uploadKnowledgeFile(client, { botId, path: source, name, fetchImpl }), { ...file, sha256: hash });
  assert.deepEqual(await listKnowledgeFiles(client, { botId }), { files: [file], nextPageToken: null, totalBytes: 5, canEdit: true });
  assert.deepEqual(await downloadKnowledgeFile(client, { botId, path: key, output, fetchImpl }),
    { path: key, output, sizeBytes: 5, contentType: 'text/plain', sha256: hash });
  assert.deepEqual(await readFile(output), bytes);
  assert.deepEqual(await deleteKnowledgeFile(client, { botId, name }), { name });
  assert.equal((await listKnowledgeFiles(client, { botId })).files.length, 0);
  assert.deepEqual((await readdir(directory)).sort(), ['input.bin', 'output.txt']);
});

test('knowledge uploads never transfer or finalize an invalid or renamed signed target', async t => {
  const directory = await sandbox(t);
  const source = path.join(directory, name);
  await writeFile(source, bytes);
  for (const [response, code] of [
    [{ ...target, finalName: 'different.txt' }, 'INVALID_RESPONSE'],
    [{ ...target, url: 'http://storage.example/upload' }, 'INVALID_STORAGE_URL'],
    [{ ...target, headers: { Authorization: 'must-not-forward' } }, 'UNSAFE_STORAGE_HEADER'],
  ]) {
    const client = mockClient({ BeginGrokBotAgentFileUpload: response });
    await assert.rejects(uploadKnowledgeFile(client, {
      botId, path: source, fetchImpl: () => assert.fail('Unexpected storage transfer'),
    }), { code });
    assert.deepEqual(client.calls.map(call => call[0]), ['resolveBot', 'BeginGrokBotAgentFileUpload']);
  }
});

test('knowledge downloads reject a differently scoped signed result and never leave partial files', async t => {
  const directory = await sandbox(t);
  const output = path.join(directory, 'result.txt');
  const client = mockClient({ ResolveGrokBotAgentFileReads: { reads: [{ ...read, path: key + '-different' }] } });
  await assert.rejects(downloadKnowledgeFile(client, {
    botId, path: key, output, fetchImpl: () => assert.fail('Unexpected storage request'),
  }), { code: 'INVALID_RESPONSE' });
  assert.deepEqual(await readdir(directory), []);
});

test('knowledge argument errors and unsupported file sizes fail before any remote call', async t => {
  const directory = await sandbox(t);
  const source = path.join(directory, name);
  await writeFile(source, bytes);
  const client = mockClient();
  await assert.rejects(uploadKnowledgeFile(client, { botId, path: source, maxBytes: 4 }), { code: 'FILE_TOO_LARGE' });
  await assert.rejects(deleteKnowledgeFile(client, { botId, name: '../reference.txt' }), { code: 'INVALID_FILE_NAME' });
  await assert.rejects(downloadKnowledgeFile(client, { botId, path: key + '/../other', output: source }),
    { code: 'INVALID_REMOTE_PATH' });
  await assert.rejects(downloadKnowledgeFile(client, { botId, path: key, output: source }), { code: 'DESTINATION_EXISTS' });
  assert.deepEqual(client.calls, []);
});

test('legacy agent-file inventory accepts modern relative storage keys and existing absolute paths', async () => {
  const absolute = '/store/legacy.txt';
  const client = mockClient({ ListGrokBotAgentFiles: { files: [rawFile, { ...rawFile, path: absolute }], totalBytes: '10' } });
  const result = await listArtifacts(client, botId);
  assert.deepEqual(result.files.map(entry => entry.path), [key, absolute]);
});
