import { BotterError, invalid } from './sdk-errors.mjs';

const MAX_UINT64 = 18446744073709551615n;
const MIN_INT64 = -9223372036854775808n;
const MAX_INT64 = 9223372036854775807n;
const searchTargets = Object.freeze({
  messages: 'GROK_BOT_TRANSCRIPT_SEARCH_TARGET_MESSAGES',
  files: 'GROK_BOT_TRANSCRIPT_SEARCH_TARGET_FILES',
});

function responseError(field) {
  return new BotterError(`The provider returned an invalid ${field}.`);
}

function record(value, field) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw responseError(field);
  return value;
}

function responseText(value, field, required = false) {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || required && !value.trim()) throw responseError(field);
  return value;
}

function decimal(value, min, max) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== 'string' || !/^-?\d{1,20}$/.test(value)) return null;
  const converted = BigInt(value);
  return converted >= min && converted <= max ? converted.toString() : null;
}

function timestamp(value, field) {
  if (value == null) return null;
  const result = decimal(value, MIN_INT64, MAX_INT64);
  if (result === null) throw responseError(field);
  return result;
}

function dimension(value, field) {
  if (value == null) return null;
  if (!Number.isInteger(value) || value < 0 || value > 4294967295) throw responseError(field);
  return value;
}

function rows(value, field) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw responseError(field);
  return value;
}

async function resolveAgentId(client, botId, options) {
  if (typeof botId !== 'string' || !botId.trim()) throw invalid('botId must be a bot name or ID.');
  const bot = await client.resolveBot(botId, options);
  return responseText(bot?.agentId, 'bot identity', true);
}

function checkedSearchMatch(value, agentId) {
  const match = record(value, 'search match');
  if (match.agentId !== agentId) throw responseError('search result scope');
  return match;
}

function messageMatch(value, agentId, beforeSeq) {
  const match = checkedSearchMatch(value, agentId);
  const seq = decimal(match.seq, 0n, MAX_UINT64);
  if (seq === null || beforeSeq !== undefined && BigInt(seq) >= BigInt(beforeSeq)) throw responseError('search sequence');
  return {
    entryId: responseText(match.entryId, 'message identity', true),
    seq,
    role: responseText(match.role, 'message role'),
    snippet: responseText(match.snippet, 'message snippet') ?? '',
    timestampMs: timestamp(match.timestampMs, 'message timestamp'),
  };
}

function fileMatch(value, agentId) {
  const match = checkedSearchMatch(value, agentId);
  return {
    entryId: responseText(match.entryId, 'file entry identity', true),
    fileName: responseText(match.fileName, 'file name', true),
    ext: responseText(match.ext, 'file extension'),
    mime: responseText(match.mime, 'file media type'),
    kind: responseText(match.kind, 'file kind'),
    timestampMs: timestamp(match.timestampMs, 'file timestamp'),
    width: dimension(match.width, 'file width'),
    height: dimension(match.height, 'file height'),
  };
}

export async function searchNative(client, {
  botId, query, target = 'messages', limit = 20, beforeSeq, continuation, signal, timeoutMs,
}) {
  if (typeof query !== 'string' || !query.trim()) throw invalid('query must be a nonempty string.');
  if (typeof target !== 'string' || !Object.hasOwn(searchTargets, target)) throw invalid('target must be messages or files.');
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid('limit must be an integer from 1 to 100.');
  if (continuation !== undefined) throw invalid('Use beforeSeq to paginate message search.');
  if (beforeSeq !== undefined) {
    if (target !== 'messages') throw invalid('beforeSeq is available for message search.');
    beforeSeq = decimal(beforeSeq, 0n, MAX_UINT64);
    if (beforeSeq === null) throw invalid('beforeSeq must be a uint64 decimal string or safe integer.');
  }

  const options = { signal, timeoutMs };
  const agentId = await resolveAgentId(client, botId, options);
  const result = record(await client.rpc('SearchGrokBotTranscripts', {
    agentId, query, target: searchTargets[target], limit,
    ...(beforeSeq === undefined ? {} : { beforeSeq }),
  }, options), 'search result');
  const messages = rows(result.messageMatches, 'message matches').map(match => messageMatch(match, agentId, beforeSeq));
  const files = rows(result.fileMatches, 'file matches').map(match => fileMatch(match, agentId));
  if (messages.length + files.length > limit || (target === 'messages' ? files : messages).length) throw responseError('search result limit or target');
  if (result.complete !== undefined && typeof result.complete !== 'boolean') throw responseError('search completion flag');
  const nextBeforeSeq = messages.reduce((earliest, { seq }) =>
    earliest === null || BigInt(seq) < BigInt(earliest) ? seq : earliest, null);
  return {
    botId: agentId, target, messages, files, nextBeforeSeq,
    complete: result.complete ?? false,
    continuation: responseText(result.continuation, 'search continuation') || null,
  };
}

function validateSkillName(value) {
  if (typeof value !== 'string' || !value.trim()) throw invalid('name must be a nonempty string.');
}

function skillResult(value) {
  const skill = record(value, 'skill');
  return {
    name: responseText(skill.name, 'skill name', true),
    description: responseText(skill.description, 'skill description') ?? '',
    content: responseText(skill.content, 'skill content'),
    updatedAtMs: timestamp(skill.updatedAtMs, 'skill update timestamp'),
    lastUsedAtMs: timestamp(skill.lastUsedAtMs, 'skill last use timestamp'),
  };
}

export async function listSkills(client, { botId, signal, timeoutMs }) {
  const options = { signal, timeoutMs };
  const agentId = await resolveAgentId(client, botId, options);
  const result = record(await client.rpc('ListGrokBotAgentBotSkills', { agentId }, options), 'skill list');
  return { botId: agentId, skills: rows(result.skills, 'skills').map(skillResult) };
}

async function writeSkill(client, method, { botId, name, content, description, expectedContent, expectedDescription, signal, timeoutMs }) {
  validateSkillName(name);
  if (typeof content !== 'string' || !content.trim()) throw invalid('content must be a nonempty string.');
  if ((expectedContent === undefined) !== (expectedDescription === undefined)) throw invalid('Supply expectedContent and expectedDescription together.');
  if (method === 'AddGrokBotAgentSkill' && expectedContent !== undefined) throw invalid('Expected values apply to skill updates.');
  const body = { name, content };
  for (const [key, value] of Object.entries({ description, expectedContent, expectedDescription })) {
    if (value === undefined) continue;
    if (typeof value !== 'string') throw invalid(`${key} must be a string.`);
    body[key] = value;
  }
  const options = { signal, timeoutMs };
  const agentId = await resolveAgentId(client, botId, options);
  const result = record(await client.rpc(method, { agentId, ...body }, options), 'skill response');
  const skill = skillResult(result.skill);
  if (skill.name !== name) throw responseError('skill identity');
  return { botId: agentId, skill };
}

export function createSkill(client, input) {
  return writeSkill(client, 'AddGrokBotAgentSkill', input);
}

export function updateSkill(client, input) {
  return writeSkill(client, 'UpdateGrokBotAgentSkill', input);
}

export async function deleteSkill(client, { botId, name, signal, timeoutMs }) {
  validateSkillName(name);
  const options = { signal, timeoutMs };
  const agentId = await resolveAgentId(client, botId, options);
  await client.rpc('RemoveGrokBotAgentSkill', { agentId, name }, options);
  return { botId: agentId, name };
}
