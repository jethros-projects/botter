import { createHash } from 'node:crypto';
import {
  boundedInteger, byteCount, downloadStore, ensureNotAborted, fail, fileMimeType,
  knowledgeStoragePath, publishDownload, put, readInput, rpcOptions, settings,
} from './file-transfer.mjs';

const MAX_KNOWLEDGE_BYTES = 5 * 1024 * 1024;
const BOT_FILE_STORE = 'GROK_BOT_AGENT_FILE_STORE_BOT';

function knowledgeSettings(options) {
  const maxBytes = boundedInteger(options.maxBytes, MAX_KNOWLEDGE_BYTES, 1, MAX_KNOWLEDGE_BYTES, 'maxBytes');
  return settings({ ...options, maxBytes });
}

function fileName(value, code = 'INVALID_FILE_NAME') {
  if (typeof value !== 'string' || !value.trim() || value.length > 255
    || value === '.' || value === '..' || /[/\\\x00-\x1f\x7f]/.test(value)) {
    throw fail(code, 'A knowledge file name must be a single nonempty name without path separators or control characters.');
  }
  return value;
}

function fileMetadata(file) {
  if (!file || typeof file !== 'object' || Array.isArray(file)
      || (file.etag !== undefined && typeof file.etag !== 'string')) {
    throw fail('INVALID_RESPONSE', 'Grok Bot returned invalid knowledge file metadata.');
  }
  return {
    name: fileName(file.name, 'INVALID_RESPONSE'),
    path: knowledgeStoragePath(file.path, 'INVALID_RESPONSE'),
    sizeBytes: byteCount(file.sizeBytes ?? 0, 'file size'),
    contentType: typeof file.contentType === 'string' && file.contentType
      ? file.contentType : 'application/octet-stream',
    ...(file.updatedAtMs === undefined ? {} : { updatedAtMs: String(byteCount(file.updatedAtMs, 'file modification time')) }),
    ...(file.etag === undefined ? {} : { etag: file.etag }),
  };
}

function botQuery(value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw fail('INVALID_BOT', 'Specify a bot ID or name.');
  }
  return value;
}

async function resolveAgentId(client, botId, signal) {
  ensureNotAborted(signal);
  const bot = await client.resolveBot(botId, { signal });
  ensureNotAborted(signal);
  if (typeof bot?.agentId !== 'string' || !bot.agentId)
    throw fail('INVALID_BOT', 'The selected bot has no agent ID.');
  return bot.agentId;
}

export async function listKnowledgeFiles(client, options) {
  const config = knowledgeSettings(options);
  const pageToken = options.pageToken ?? '';
  if (typeof pageToken !== 'string' || pageToken.includes('\0'))
    throw fail('INVALID_OPTION', 'pageToken must be a string.');
  const agentId = await resolveAgentId(client, botQuery(options.botId), config.signal);
  const result = await client.rpc('ListGrokBotAgentFiles', { agentId, pageToken }, rpcOptions(config));
  const files = result?.files ?? [];
  const nextPageToken = result?.nextPageToken ?? '';
  if (!result || !Array.isArray(files) || typeof nextPageToken !== 'string'
    || (result.canEdit !== undefined && typeof result.canEdit !== 'boolean')) {
    throw fail('INVALID_RESPONSE', 'Grok Bot returned an invalid knowledge file page.');
  }
  return {
    files: files.map(fileMetadata),
    nextPageToken: nextPageToken || null,
    totalBytes: byteCount(result.totalBytes ?? 0, 'total file size'),
    canEdit: result.canEdit === true,
  };
}

export async function uploadKnowledgeFile(client, options) {
  const config = knowledgeSettings(options);
  const botId = botQuery(options.botId);
  if (options.name !== undefined) fileName(options.name);
  const mimeType = options.mimeType === undefined ? undefined : fileMimeType('', options.mimeType);
  const { fileName: localName, bytes } = await readInput(options.path, config.maxBytes, config.signal);
  if (!bytes.length) throw fail('INVALID_FILE', 'Knowledge file upload requires a nonempty file.');
  const name = fileName(options.name ?? localName);
  const contentType = fileMimeType(name, mimeType);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const agentId = await resolveAgentId(client, botId, config.signal);
  const target = await client.rpc('BeginGrokBotAgentFileUpload', {
    agentId, fileName: name, sizeBytes: String(bytes.length), sha256Hex: sha256, contentType,
  }, rpcOptions(config));
  if (typeof target?.uploadToken !== 'string' || !target.uploadToken || target.finalName !== name) {
    throw fail('INVALID_RESPONSE', 'Grok Bot did not bind the upload target to the requested knowledge file name.');
  }

  await put(config, target, bytes);
  ensureNotAborted(config.signal);
  const completed = await client.rpc('FinishGrokBotAgentFileUpload', {
    agentId, uploadToken: target.uploadToken,
  }, rpcOptions(config));
  const file = fileMetadata(completed?.file);
  if (file.name !== name || file.sizeBytes !== bytes.length) {
    throw fail('INVALID_RESPONSE', 'The finalized knowledge file differs from the requested name or size.');
  }
  return { ...file, sha256 };
}

export async function downloadKnowledgeFile(client, options) {
  const config = knowledgeSettings(options);
  const path = knowledgeStoragePath(options.path);
  if (options.overwrite !== undefined && typeof options.overwrite !== 'boolean')
    throw fail('INVALID_OPTION', 'overwrite must be a boolean.');
  const botId = botQuery(options.botId);
  const result = await publishDownload(config, options.output, options.overwrite, async (handle, digest) => {
    const agentId = await resolveAgentId(client, botId, config.signal);
    const resolved = await client.rpc('ResolveGrokBotAgentFileReads', {
      agentId, store: BOT_FILE_STORE, paths: [path],
    }, rpcOptions(config));
    const reads = resolved?.reads;
    if (!Array.isArray(reads) || reads.length !== 1 || reads[0]?.path !== path) {
      throw fail('INVALID_RESPONSE', 'Grok Bot did not resolve this exact knowledge file path.');
    }
    const read = reads[0];
    if (![1, 'STORE', 'GROK_BOT_ATTACHMENT_READ_OUTCOME_STORE'].includes(read.outcome)) {
      throw fail('UNSUPPORTED_READ_OUTCOME', 'Grok Bot did not return a signed store read for this knowledge file.');
    }
    return downloadStore(config, read, handle, digest);
  });
  return {
    path, output: result.output, sizeBytes: result.metadata.sizeBytes,
    contentType: result.metadata.contentType, sha256: result.sha256,
  };
}

export async function deleteKnowledgeFile(client, options) {
  const config = knowledgeSettings(options);
  const name = fileName(options.name);
  const agentId = await resolveAgentId(client, botQuery(options.botId), config.signal);
  await client.rpc('DeleteGrokBotAgentFile', { agentId, name }, rpcOptions(config));
  return { name };
}
