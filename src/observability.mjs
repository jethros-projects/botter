import { listRoutines } from './routines.mjs';
import { BotterError, invalid } from './sdk-errors.mjs';

const invalidResponse = field => new BotterError(`The service returned invalid ${field}.`);

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidResponse(field);
  return value;
}

function array(value, field) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalidResponse(field);
  return value;
}

function string(value, field, { optional = false } = {}) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || (!optional && !value.trim())) throw invalidResponse(field);
  return value;
}

function millis(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === 'string' && /^\d{1,19}$/.test(value) && BigInt(value) <= 9223372036854775807n) {
    return value;
  }
  throw invalidResponse(field);
}

function enumeration(value, field) {
  if ((typeof value === 'string' && value.length > 0) || Number.isInteger(value)) return value;
  throw invalidResponse(field);
}

function optionalText(input, field) {
  if (input !== undefined && (typeof input !== 'string' || !input.trim() || input.includes('\0'))) {
    throw invalid(`${field} must be a nonempty string.`);
  }
}

function routineSummary(routine, bot, rich = false) {
  object(routine, 'routine');
  const name = string(routine.name, 'routine name');
  const isEnabled = routine.isEnabled ?? false;
  if (typeof isEnabled !== 'boolean') throw invalidResponse('routine enabled status');
  return {
    ...bot,
    routineId: string(rich ? routine.routineId : routine.id, 'local routine ID'),
    automationId: string(rich ? routine.automationId : routine.serverAutomationId, 'server routine ID'),
    name,
    isEnabled,
    createdAtMs: millis(rich ? routine.createdAtMs : routine.createdAt, 'routine creation time'),
    nextRunAtMs: millis(rich ? routine.nextRunAtMs : routine.nextRunAt, 'next routine run time'),
    ...(rich ? {
      triggerDescription: string(routine.triggerDescription, 'routine trigger description', { optional: true }),
      schedule: string(routine.schedule, 'routine schedule', { optional: true }),
      allowedActions: array(routine.viewerPermissions?.allowedActions, 'routine actions')
        .map(value => enumeration(value, 'routine action')),
    } : { triggerType: string(routine.trigger?.type, 'routine trigger type') }),
  };
}

const botSummary = (botId, botName) => ({
  botId: string(botId, 'bot ID'),
  botName: string(botName, 'bot name', { optional: true }),
});

export async function routineInventory(client, { botId, timeZone, signal, timeoutMs } = {}) {
  optionalText(botId, 'botId');
  optionalText(timeZone, 'timeZone');
  if (timeZone !== undefined) {
    try { new Intl.DateTimeFormat('en', { timeZone }); }
    catch { throw invalid('timeZone must be a valid IANA time zone.'); }
  }
  signal?.throwIfAborted();
  const request = { signal, timeoutMs };
  const routines = [];
  const unavailableBots = [];
  if (botId === undefined) {
    const accountRoutines = await listRoutines(client, { timeZone, ...request, reportUnavailable: true });
    for (const row of accountRoutines) {
      const target = botSummary(row.agentId, row.botName);
      if (row.unavailable) unavailableBots.push(target);
      else routines.push(routineSummary(row, target));
    }
    return { scope: 'account', routines, unavailableBots };
  }

  const bot = await client.resolveBot(botId, request);
  const target = botSummary(bot?.agentId, bot?.name);
  if (bot.harness !== 'temporal') {
    return { scope: 'bot', routines, unavailableBots: [target] };
  }
  const response = object(await client.rpc('ListGrokBotAgentRoutines', {
    agentId: target.botId, ...(timeZone === undefined ? {} : { timeZone }),
  }, request), 'routine response');
  return {
    scope: 'bot',
    routines: array(response.routines, 'routines').map(routine => routineSummary(routine, target, true)),
    unavailableBots,
  };
}

function usageRow(row) {
  object(row, 'usage bucket');
  const ppm = row.ppm ?? 0;
  if (!Number.isSafeInteger(ppm) || ppm < 0) throw invalidResponse('usage value');
  return { dayMs: millis(row.dayMs, 'usage day'), ppm };
}

export async function getUsage(client, { signal, timeoutMs } = {}) {
  signal?.throwIfAborted();
  const response = object(await client.rpc('GetGrokBotUsageBreakdown', {}, {
    service: 'DashboardService', signal, timeoutMs,
  }), 'usage response');
  if (response.weeklyLimitPpm === undefined) return { weeklyLimit: null };
  const week = object(response.weeklyLimitPpm, 'weekly usage');
  return {
    weeklyLimit: {
      periodStartMs: millis(week.periodStartMs, 'usage period start'),
      periodEndMs: millis(week.periodEndMs, 'usage period end'),
      bySource: array(week.bySource, 'usage source buckets').map(row => ({
        ...usageRow(row), source: enumeration(row.source ?? 0, 'usage source'),
      })),
      byBot: array(week.byBot, 'usage bot buckets').map(row => ({
        ...usageRow(row), botId: string(row.botId, 'usage bot ID'),
      })),
    },
  };
}

function changelogEntry(entry) {
  object(entry, 'changelog entry');
  return {
    platform: string(entry.platform, 'release platform'),
    version: string(entry.version, 'release version'),
    title: string(entry.title, 'release title'),
    releasedOn: string(entry.releasedOn, 'release date'),
    includes: array(entry.includes, 'included releases').map(value => string(value, 'included release')),
    items: array(entry.items, 'changelog items').map(item => {
      object(item, 'changelog item');
      return Object.fromEntries(['changeId', 'surface', 'minVersion', 'kind', 'plan', 'description']
        .map(key => [key, string(item[key], `changelog item ${key}`, { optional: true })]));
    }),
  };
}

export async function listChangelog(client, { pageSize = 10, pageToken, signal, timeoutMs } = {}) {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50) {
    throw invalid('pageSize must be an integer from 1 to 50.');
  }
  optionalText(pageToken, 'pageToken');
  signal?.throwIfAborted();
  const response = object(await client.rpc('ListPublicGrokBotChangelog', {
    pageSize, ...(pageToken === undefined ? {} : { pageToken }),
  }, { signal, timeoutMs }), 'changelog response');
  return {
    entries: array(response.entries, 'changelog entries').map(changelogEntry),
    nextPageToken: string(response.nextPageToken, 'next page token', { optional: true }) || null,
  };
}
