import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, open, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

// Exercise the packed application API and CLI through their public entrypoints.
if (process.env.BOTTER_E2E_CONFIRM !== '1') {
  console.error('Live checks create one disposable bot and send synthetic messages. Set BOTTER_E2E_CONFIRM=1 to run.');
  process.exit(2);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const execute = promisify(execFile);
const runId = randomUUID();
const cleanupOnly = process.argv[2] === '--cleanup';
const checkWorkflows = process.env.BOTTER_E2E_WORKFLOWS === '1';
const checkRoutines = checkWorkflows || process.env.BOTTER_E2E_ROUTINES === '1';
if (process.argv.length > 2 && (!cleanupOnly || process.argv.length !== 4)) throw new Error('Use --cleanup work/e2e/RUN_ID/journal.json, or no arguments.');
const previousJournal = cleanupOnly ? path.resolve(root, process.argv[3]) : undefined;
if (previousJournal && (!previousJournal.startsWith(`${path.join(root, 'work', 'e2e')}${path.sep}`) || path.basename(previousJournal) !== 'journal.json')) throw new Error('Cleanup requires a journal inside this checkout work/e2e directory.');
const directory = cleanupOnly ? path.dirname(previousJournal) : path.join(root, 'work', 'e2e', runId);
await mkdir(directory, { recursive: true, mode: 0o700 });
await chmod(directory, 0o700);
const journalFile = path.join(directory, 'journal.json');
const reportFile = path.join(directory, 'report.json');
const journal = cleanupOnly ? JSON.parse(await readFile(previousJournal, 'utf8'))
  : { runId, state: 'planned', botId: randomUUID(), name: `Botter SDK E2E ${runId.slice(0, 8)}`, messages: [], created: false, cleanup: 'pending' };
assert.match(journal.botId, /^[0-9a-f-]{36}$/i); assert.equal(journal.name, `Botter SDK E2E ${journal.runId.slice(0, 8)}`);
assert.match(journal.runId, /^[0-9a-f-]{36}$/i);
const routineName = `Botter routine E2E ${journal.runId.slice(0, 8)}`;
const routinePrompt = 'Reply with a short acknowledgement in this conversation. Do not use tools or contact other services.';
if (journal.routine) assert.equal(journal.routine.name, routineName);
const searchMarker = `bottere2e${journal.runId.slice(0, 8)}`;
const searchSeed = checkWorkflows ? ` Search marker ${searchMarker}.` : '';
const attachmentName = checkWorkflows ? `${searchMarker}.txt` : 'botter-e2e.txt';
const workflowFixtures = ['sdk', 'cli'].flatMap(surface => [
  { surface, kind: 'skill', name: `${searchMarker}-${surface}` },
  { surface, kind: 'knowledge', name: `${searchMarker}-${surface}-knowledge.txt` },
]);
for (const asset of journal.workflowAssets ?? []) {
  assert(workflowFixtures.some(fixture => fixture.name === asset.name && fixture.kind === asset.kind), 'Unknown workflow fixture in journal.');
}
const report = { service: 'botter', startedAt: new Date().toISOString(), steps: [], cleanup: { status: 'pending', remainingFixtures: 0 } };
const shutdown = new AbortController();
const durationMs = checkWorkflows ? 600000 : checkRoutines ? 480000 : 360000;
const totalTimer = setTimeout(() => shutdown.abort(new DOMException('Live check deadline reached.', 'TimeoutError')), durationMs);
const interrupt = () => shutdown.abort(new DOMException('Live check interrupted.', 'AbortError'));
process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
let client, createClient, installed, cli, subscription, watchTask, watchSeen = false, packedFiles;

async function saveJournal() {
  const temporary = `${journalFile}.tmp`;
  const handle = await open(temporary, 'w', 0o600);
  try { await handle.writeFile(`${JSON.stringify(journal, null, 2)}\n`); await handle.sync(); }
  finally { await handle.close(); }
  await rename(temporary, journalFile);
}
function safeError(error) {
  return { code: typeof error?.code === 'string' && /^[\w.-]{1,80}$/.test(error.code) ? error.code : error?.name === 'AssertionError' ? 'ASSERTION_FAILED' : 'OPERATION_FAILED',
    ...(Number.isInteger(error?.status) ? { status: error.status } : {}),
    ...(error?.routineOutcome ? { routineOutcome: error.routineOutcome } : {}) };
}
async function step(name, action) {
  const started = Date.now();
  console.log(JSON.stringify({ step: name, status: 'running' }));
  try {
    const details = await action();
    const result = { name, status: 'passed', durationMs: Date.now() - started, ...details };
    report.steps.push(result); console.log(JSON.stringify(result)); return details;
  } catch (error) {
    const result = { name, status: 'failed', durationMs: Date.now() - started, ...safeError(error) };
    report.steps.push(result); console.log(JSON.stringify(result)); throw error;
  }
}
function request(timeoutMs = 30000) { return { signal: shutdown.signal, timeoutMs }; }
async function command(args, { timeoutMs = 45000, cleanup = false } = {}) {
  try {
    const result = await execute(process.execPath, [cli, ...args], { cwd: directory, encoding: 'utf8', timeout: timeoutMs,
      signal: cleanup ? AbortSignal.timeout(timeoutMs) : shutdown.signal, maxBuffer: 1024 * 1024 });
    return result.stdout.trim() ? JSON.parse(result.stdout) : undefined;
  } catch (error) {
    // Never include subprocess output, command arguments, or private responses in errors.
    let details;
    try { details = JSON.parse(error.stderr.trim().split('\n').at(-1)); } catch {}
    const routineOutcome = new Map([
      ['The created native routine differs from the requested specification; inspect it before triggering.', 'specification-mismatch'],
      ['The routine creation message was refused.', 'message-refused'],
      ['More than one matching routine appeared; inspect the catalog before continuing.', 'multiple-matches'],
    ]).get(details?.reason);
    throw Object.assign(new Error('Installed CLI check failed.'), {
      code: typeof details?.code === 'string' ? details.code : 'CLI_FAILED', status: details?.status, routineOutcome,
    });
  }
}
async function findRoutineFixture(options) {
  const routines = await command(['routines', journal.botId], options);
  assert(Array.isArray(routines));
  const id = journal.routine?.id;
  const matches = routines.filter(routine => routine.name === routineName || id && routine.id === id);
  assert(matches.length <= 1, 'Routine fixture label must be unique.');
  const [routine] = matches;
  if (routine) {
    assert.equal(routine.agentId, journal.botId);
    assert.equal(routine.name, routineName);
    assert(typeof routine.id === 'string' && routine.id.length > 0);
    if (id) assert.equal(routine.id, id);
  }
  return routine;
}
async function removeRoutineFixture(routine, options) {
  assert.notEqual(journal.routine.state, 'delete-dispatched', 'Read back an uncertain deletion without sending it again.');
  Object.assign(journal.routine, { id: routine.id, state: 'delete-dispatched' });
  await saveJournal();
  await command(['routine-delete', journal.botId, routine.id], options);
  assert.equal(await findRoutineFixture(options), undefined);
  journal.routine.state = 'deleted';
  await saveJournal();
}
async function workflowStep(name, action) {
  try { return await step(name, action); }
  catch (error) { report.failure ??= safeError(error); process.exitCode = 1; }
}
async function eventuallyRead(read, matched) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const value = await read();
    if (matched(value)) return value;
    await pause(1000, undefined, { signal: shutdown.signal });
  }
  throw Object.assign(new Error('Fixture was not indexed before the read deadline.'), { code: 'FIXTURE_NOT_INDEXED' });
}
async function readWorkflowAsset(sdk, asset, options) {
  const input = { botId: journal.botId };
  const rows = asset.kind === 'skill' ? (await sdk.listSkills(input, options)).skills
    : (await sdk.listKnowledgeFiles(input, options)).files;
  const matches = rows.filter(row => row.name === asset.name);
  assert(matches.length <= 1, 'Workflow fixture name must be unique.');
  return matches[0];
}
async function updateWorkflowAsset(fixture, state) {
  journal.workflowAssets ??= [];
  let asset = journal.workflowAssets.find(row => row.name === fixture.name);
  if (!asset) {
    asset = { name: fixture.name, kind: fixture.kind };
    journal.workflowAssets.push(asset);
  }
  asset.state = state;
  await saveJournal();
}
async function verifyNativeSearch(surface) {
  const history = await client.history({ botId: journal.botId, limit: 50 }, request());
  const seeded = new Set(history.messages.filter(message => message.text?.includes(searchMarker) && message.id).map(message => message.id));
  assert(seeded.size >= 2, 'Synthetic search messages must exist in history.');
  const read = (target, query, limit, beforeSeq) => surface === 'sdk'
    ? client.searchNative({ botId: journal.botId, target, query, limit, ...(beforeSeq === undefined ? {} : { beforeSeq }) }, request())
    : command(['search-native', journal.botId, '--target', target, '--query', query, '--limit', String(limit),
      ...(beforeSeq === undefined ? [] : ['--before', beforeSeq])]);
  const findSeeds = result => result.messages.filter(message => seeded.has(message.entryId));
  const messages = await eventuallyRead(() => read('messages', searchMarker, 20), result => findSeeds(result).length >= 1);
  assert.equal(messages.botId, journal.botId);
  assert.equal(messages.target, 'messages');
  const seedMatches = findSeeds(messages);
  for (const message of seedMatches) assert.match(message.seq, /^\d+$/);
  let beforeSeqVerified = false;
  if (seedMatches.length >= 2) {
    const newest = seedMatches.reduce((latest, match) => BigInt(match.seq) > BigInt(latest.seq) ? match : latest);
    const older = await read('messages', searchMarker, 20, newest.seq);
    const knownOlder = new Set(seedMatches.filter(message => BigInt(message.seq) < BigInt(newest.seq)).map(message => message.entryId));
    assert(older.messages.some(message => knownOlder.has(message.entryId)));
    assert(older.messages.every(message => BigInt(message.seq) < BigInt(newest.seq)));
    beforeSeqVerified = true;
  }
  const files = await eventuallyRead(() => read('files', attachmentName, 10), result => result.files.some(file => file.fileName === attachmentName));
  assert.equal(files.botId, journal.botId);
  assert.equal(files.target, 'files');
  assert(files.files.some(file => file.fileName === attachmentName && file.entryId));
  return { syntheticMessagesFound: seedMatches.length, beforeSeqVerified, transcriptAttachmentFound: true };
}
async function verifySkillLifecycle(fixture) {
  const { surface, name } = fixture;
  const input = { botId: journal.botId, name };
  const description = 'Disposable Botter end-to-end skill.';
  const content = `---\nname: ${name}\ndescription: ${description}\n---\nReturn the phrase BTTR_SKILL_ALPHA.\n`;
  const revised = content.replace('BTTR_SKILL_ALPHA', 'BTTR_SKILL_BRAVO');
  const list = async () => surface === 'sdk' ? client.listSkills({ botId: journal.botId }, request()) : command(['skills', journal.botId]);
  const find = async () => (await list()).skills.find(skill => skill.name === name);
  const firstPath = path.join(directory, `${name}-first.md`), revisedPath = path.join(directory, `${name}-revised.md`);
  const expectedPath = path.join(directory, `${name}-expected.md`);
  assert.equal(await find(), undefined);
  await updateWorkflowAsset(fixture, 'create-dispatched');
  let created;
  if (surface === 'sdk') created = await client.createSkill({ ...input, description, content }, request());
  else {
    await writeFile(firstPath, content, { mode: 0o600 });
    created = await command(['skill-create', journal.botId, name, '--file', firstPath, '--description', description]);
  }
  assert.equal(created.skill.name, name);
  const first = await find();
  assert(first?.content?.includes('BTTR_SKILL_ALPHA'));
  assert.equal(first.description, description);
  await updateWorkflowAsset(fixture, 'update-dispatched');
  const expectedDescription = first.description;
  if (surface === 'sdk') {
    await client.updateSkill({ ...input, description, content: revised, expectedContent: first.content, expectedDescription }, request());
  } else {
    await writeFile(revisedPath, revised, { mode: 0o600 });
    await writeFile(expectedPath, first.content, { mode: 0o600 });
    await command(['skill-update', journal.botId, name, '--file', revisedPath, '--description', description,
      '--expected-file', expectedPath, '--expected-description', expectedDescription]);
  }
  assert((await find())?.content?.includes('BTTR_SKILL_BRAVO'));
  await updateWorkflowAsset(fixture, 'delete-dispatched');
  if (surface === 'sdk') await client.deleteSkill(input, request());
  else await command(['skill-delete', journal.botId, name]);
  assert.equal(await find(), undefined);
  await updateWorkflowAsset(fixture, 'deleted');
  return { createdAndReadBack: true, conditionalUpdateReadBack: true, deletionVerified: true };
}
async function verifyKnowledgeLifecycle(fixture, input, bytes) {
  const { surface, name } = fixture;
  const list = () => surface === 'sdk' ? client.listKnowledgeFiles({ botId: journal.botId }, request())
    : command(['knowledge-files', journal.botId]);
  const find = async () => (await list()).files.find(file => file.name === name);
  assert.equal(await find(), undefined);
  await updateWorkflowAsset(fixture, 'create-dispatched');
  const uploaded = surface === 'sdk'
    ? await client.uploadKnowledgeFile({ botId: journal.botId, path: input, name, mimeType: 'text/plain' }, request(45000))
    : await command(['knowledge-upload', journal.botId, input, '--name', name, '--mime-type', 'text/plain']);
  assert.equal(uploaded.name, name);
  assert.equal(uploaded.sha256, sha256(bytes));
  const stored = await find();
  assert.equal(stored?.path, uploaded.path);
  assert.equal(stored?.sizeBytes, bytes.length);
  const output = path.join(directory, `${name}.download`);
  const downloaded = surface === 'sdk' ? await client.downloadKnowledgeFile({ botId: journal.botId, path: stored.path, output }, request(45000))
    : await command(['knowledge-download', journal.botId, stored.path, '--out', output]);
  assert.equal(downloaded.sha256, uploaded.sha256);
  assert.equal(sha256(await readFile(output)), uploaded.sha256);
  await updateWorkflowAsset(fixture, 'delete-dispatched');
  if (surface === 'sdk') await client.deleteKnowledgeFile({ botId: journal.botId, name }, request());
  else await command(['knowledge-delete', journal.botId, name]);
  assert.equal(await find(), undefined);
  await updateWorkflowAsset(fixture, 'deleted');
  return { listed: true, downloadHashMatched: true, sizeBytes: bytes.length, deletionVerified: true };
}
async function verifyRoutineInventory(surface) {
  const fixture = await findRoutineFixture();
  assert(fixture);
  const read = botId => surface === 'sdk' ? client.routineInventory(botId ? { botId } : {}, request())
    : command(['routine-inventory', ...(botId ? [botId] : [])]);
  const account = await read();
  const scoped = await read(journal.botId);
  assert.equal(account.scope, 'account');
  assert.equal(scoped.scope, 'bot');
  assert(scoped.routines.every(row => row.botId === journal.botId));
  assert(!account.unavailableBots.some(row => row.botId === journal.botId));
  const fromAccount = account.routines.find(row => row.automationId === fixture.serverAutomationId);
  const fromBot = scoped.routines.find(row => row.automationId === fixture.serverAutomationId);
  assert.equal(fromAccount?.routineId, fixture.id);
  for (const row of [fromAccount, fromBot]) {
    assert.equal(row?.name, routineName);
    assert.equal(row?.isEnabled, true);
  }
  assert(fromBot.triggerDescription?.trim() || fromBot.triggerType === 'webhook');
  return { accountFixtureMatched: true, scopedFixtureMatched: true, nativeTriggerVisible: true };
}
async function verifyUsage(surface) {
  const result = surface === 'sdk' ? await client.getUsage(request()) : await command(['usage']);
  assert(result.weeklyLimit);
  const { bySource, byBot, periodStartMs, periodEndMs } = result.weeklyLimit;
  assert(Array.isArray(bySource) && Array.isArray(byBot));
  assert([...bySource, ...byBot].every(bucket => Number.isFinite(bucket.ppm) && bucket.ppm >= 0));
  const periodVerified = typeof periodStartMs === 'string' && typeof periodEndMs === 'string' && BigInt(periodStartMs) < BigInt(periodEndMs);
  assert(periodVerified || bySource.length + byBot.length > 0);
  return { personalWeeklyUsageRead: true, sourceBuckets: bySource.length, botBuckets: byBot.length };
}
async function verifyChangelog(surface) {
  const read = token => surface === 'sdk' ? client.listChangelog({ pageSize: 2, ...(token ? { pageToken: token } : {}) }, request())
    : command(['changelog', '--page-size', '2', ...(token ? ['--page-token', token] : [])]);
  const first = await read();
  assert(first.nextPageToken);
  const second = await read(first.nextPageToken);
  const entries = [...first.entries, ...second.entries];
  assert.equal(first.entries.length, 2);
  assert(second.entries.length > 0 && second.entries.length <= 2);
  assert(entries.every(row => row.platform && row.version && row.title && row.releasedOn));
  const keys = entries.map(row => JSON.stringify([row.platform, row.version, row.releasedOn, row.title]));
  assert.equal(new Set(keys).size, entries.length);
  return { pagesRead: 2, distinctReleaseEntries: entries.length };
}
async function cleanupWorkflowAssets(sdk, outcome) {
  for (const asset of journal.workflowAssets ?? []) {
    if (asset.state === 'deleted') continue;
    try {
      const options = { timeoutMs: 30000 };
      if (await readWorkflowAsset(sdk, asset, options)) {
        assert.notEqual(asset.state, 'delete-dispatched', 'Read back an uncertain deletion without sending it again.');
        await updateWorkflowAsset(asset, 'delete-dispatched');
        const input = { botId: journal.botId, name: asset.name };
        if (asset.kind === 'skill') await sdk.deleteSkill(input, options);
        else await sdk.deleteKnowledgeFile(input, options);
        assert.equal(await readWorkflowAsset(sdk, asset, options), undefined);
      }
      await updateWorkflowAsset(asset, 'deleted');
    } catch (error) {
      outcome.workflowAssetCleanupErrors ??= [];
      outcome.workflowAssetCleanupErrors.push({ kind: asset.kind, ...safeError(error) });
    }
  }
}
async function bounded(promise, timeoutMs) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('Expected event was not observed.'), { code: 'TIMEOUT' })), timeoutMs); })]); }
  finally { clearTimeout(timer); }
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
async function installedHash() {
  const hash = createHash('sha256');
  for (const file of packedFiles) { hash.update(file); hash.update('\0'); hash.update(await readFile(path.join(installed, file))); }
  return hash.digest('hex');
}
const echo = (page, messageId, marker) => page.messages.some(message =>
  (message.id === messageId || message.entry?.clientNonce === messageId || message.entry?.batchId === messageId)
  && message.text?.includes(marker));

try {
  await saveJournal();
  await step('freeze-package', async () => {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const packed = await execute(npm, ['pack', '--ignore-scripts', '--json', '--pack-destination', directory], { cwd: root, encoding: 'utf8', timeout: 60000 });
    const [archive] = JSON.parse(packed.stdout);
    const tarball = path.join(directory, archive.filename);
    await execute(npm, ['install', '--prefix', path.join(directory, 'installed'), '--ignore-scripts', '--no-audit', '--no-fund', tarball], { encoding: 'utf8', timeout: 60000 });
    installed = path.join(directory, 'installed', 'node_modules', '@jethros-projects/botter');
    cli = path.join(installed, 'bin', 'botter.mjs');
    const consumerFile = path.join(directory, 'installed', 'sdk-consumer.mjs');
    await writeFile(consumerFile, "export const sdk = await import('@jethros-projects/botter'); export const resolved = import.meta.resolve('@jethros-projects/botter');\n", { mode: 0o600 });
    const consumer = await import(pathToFileURL(consumerFile).href);
    assert.equal(fileURLToPath(consumer.resolved), path.join(installed, 'src', 'index.mjs'));
    ({ createClient } = consumer.sdk);
    packedFiles = archive.files.map(file => file.path).sort();
    report.package = { version: archive.version, packageSha256: sha256(await readFile(tarball)), sourceSha256: await installedHash(), fileCount: archive.files.length,
      rootExportResolvedFromInstalledPackage: true, runnerSha256: sha256(await readFile(fileURLToPath(import.meta.url))) };
    journal.package = report.package; await saveJournal();
    return report.package;
  });
  client = createClient();
  if (!cleanupOnly) {
  await step('sdk-auth-and-list', async () => {
    const status = await client.auth.status(request()); assert.equal(status.authenticated, true);
    const bots = await client.listBots(request()); assert(!bots.some(bot => bot.botId === journal.botId));
    return { authenticated: true, botsDiscovered: bots.length };
  });
  await step('installed-cli-auth-and-list', async () => {
    assert.equal((await command(['auth-status'])).authenticated, true);
    return { botsDiscovered: (await command(['list'])).length };
  });
  await step('create-disposable-temporal-bot', async () => {
    journal.state = 'create-dispatched'; await saveJournal();
    await command(['bot-create', journal.name, '--id', journal.botId, '--harness', 'temporal', '--description', 'Disposable Botter canonical SDK verification fixture.',
      '--json', JSON.stringify({ kickstartRequested: false, introductionSuppressed: true })]);
    const bot = (await client.listBots(request())).find(bot => bot.botId === journal.botId);
    assert(bot && bot.name === journal.name); assert([2, 'temporal', 'TEMPORAL', 'GROK_BOT_AGENT_HARNESS_KIND_TEMPORAL'].includes(bot.harness));
    journal.created = true; journal.state = 'created'; await saveJournal(); return { disposableBotsCreated: 1 };
  });
  await step('sdk-history-and-search', async () => {
    const page = await client.history({ botId: journal.botId, limit: 10 }, request());
    assert(Array.isArray(page.messages));
    const search = await client.search({ botId: journal.botId, query: runId, maxPages: 2, pageSize: 50, limit: 10 }, request());
    assert(Array.isArray(search.messages)); return { historyMessages: page.messages.length, searchedPages: search.pages };
  });
  const bytes = Buffer.from(`Botter canonical SDK fixture ${runId}\n`, 'utf8');
  const input = path.join(directory, 'fixture.txt'), output = path.join(directory, 'download.txt');
  await writeFile(input, bytes, { mode: 0o600 });
  let uploaded;
  await step('sdk-upload-and-download', async () => {
    journal.fileSha256 = sha256(bytes); journal.fileSizeBytes = bytes.length; journal.uploadIntent = true; journal.state = 'upload-dispatched'; await saveJournal();
    uploaded = await client.upload({ botId: journal.botId, path: input, name: attachmentName }, request(45000));
    journal.remotePath = uploaded.path; await saveJournal();
    const downloaded = await client.download({ botId: journal.botId, path: uploaded.path, output }, request(45000));
    assert.equal(sha256(await readFile(output)), sha256(bytes)); assert.equal(downloaded.sha256, uploaded.sha256);
    return { sizeBytes: bytes.length, sha256: downloaded.sha256 };
  });
  let connected;
  const connection = new Promise(resolve => { connected = resolve; });
  await step('sdk-watch-start', async () => {
    subscription = await client.watch({ botId: journal.botId, maxBufferEvents: 256 }, request(180000));
    watchTask = (async () => {
      for await (const event of subscription) {
        if (event.type === 'connected') connected();
        if (event.type === 'entry' && event.message.text?.includes(runId)) watchSeen = true;
        if (['resyncRequired', 'cursorTooOld'].includes(event.type)) throw Object.assign(new Error('Transcript requires resync.'), { code: 'RESYNC_REQUIRED' });
      }
    })();
    watchTask.catch(() => {});
    await bounded(Promise.race([connection, watchTask.then(() => { throw new Error('Watch ended before connection.'); })]), 30000);
    return { connected: true };
  });
  await step('sdk-send-correlated-reply-and-readback', async () => {
    const messageId = randomUUID(); journal.messages.push({ messageId, source: 'sdk', state: 'dispatch-intent' }); await saveJournal();
    const receipt = await client.send({ botId: journal.botId, messageId,
      text: `[BOTTER_E2E ${runId}] Reply with exactly ACK_${runId}. This is a disposable smoke check. Do not run tools, contact other services, or start background work.${searchSeed}`,
      attachments: [{ remotePath: uploaded.path, name: attachmentName }], wait: true, waitTimeoutMs: 90000 }, request(110000));
    journal.messages.at(-1).state = 'receipt-returned'; await saveJournal();
    assert.equal(receipt.messageId, messageId); assert.equal(receipt.replyPending, false); assert(receipt.replies?.length > 0);
    const page = await client.history({ botId: journal.botId, limit: 50 }, request()); assert(echo(page, messageId, runId));
    const search = await client.search({ botId: journal.botId, query: runId, maxPages: 2, pageSize: 50, limit: 20 }, request()); assert(search.messages.length > 0);
    return { correlatedReplies: receipt.replies.length, echoReadback: true, searchMatches: search.messages.length, taskCompletionClaimed: false };
  });
  await step('sdk-watch-observation-and-cancellation', async () => {
    assert(watchSeen); assert(subscription.cursor?.afterUpdatedSeq);
    await subscription.cancel(); await subscription.done; await watchTask; subscription = undefined;
    return { fixtureObserved: true, cancelled: true };
  });
  await step('sdk-artifact-reference-readback', async () => {
    const artifacts = await client.artifacts({ botId: journal.botId, maxPages: 2, pageSize: 100 }, request());
    assert(artifacts.entries.some(entry => entry.path === uploaded.path)); return { fixtureReferenceFound: true };
  });
  await step('installed-cli-send-correlated-reply-and-readback', async () => {
    const messageId = randomUUID(); journal.messages.push({ messageId, source: 'cli', state: 'dispatch-intent' }); await saveJournal();
    const receipt = await command(['send', journal.botId, '--message-id', messageId, '--text', `[BOTTER_CLI_E2E ${runId}] Reply exactly CLI_ACK_${runId}. No tools or background work.${searchSeed}`, '--wait', '45'], { timeoutMs: 65000 });
    assert.equal(receipt.messageId, messageId); journal.messages.at(-1).state = 'receipt-returned'; await saveJournal();
    assert.equal(receipt.replyPending, false); assert(receipt.replies?.length > 0);
    const page = await command(['history', journal.botId, '--limit', '50']); assert(page.entries.some(entry => entry.text?.includes(`BOTTER_CLI_E2E ${runId}`)));
    const search = await command(['search', journal.botId, '--query', runId, '--pages', '2', '--limit', '20']); assert(search.entries.length > 0);
    return { correlatedReplies: receipt.replies.length, echoReadback: true, taskCompletionClaimed: false };
  });
  await step('installed-cli-download-and-bounded-watch', async () => {
    const destination = path.join(directory, 'cli-download.txt');
    await command(['download', journal.botId, uploaded.path, '--out', destination]); assert.equal(sha256(await readFile(destination)), sha256(bytes));
    // NDJSON watch is intentionally parsed separately from ordinary CLI JSON.
    const result = await execute(process.execPath, [cli, 'watch', journal.botId, '--duration', '3'], { cwd: directory, encoding: 'utf8', timeout: 15000, signal: shutdown.signal, maxBuffer: 1024 * 1024 });
    const events = result.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    return { downloadHashMatched: true, watchStopped: true, watchEvents: events.length };
  });
  if (checkWorkflows) {
    for (const surface of ['sdk', 'cli']) {
      await workflowStep(`${surface}-native-transcript-search`, () => verifyNativeSearch(surface));
      await workflowStep(`${surface}-personal-weekly-usage`, () => verifyUsage(surface));
      await workflowStep(`${surface}-changelog-pagination`, () => verifyChangelog(surface));
    }
    for (const fixture of workflowFixtures) {
      if (fixture.kind === 'skill') await workflowStep(`${fixture.surface}-skill-lifecycle`, () => verifySkillLifecycle(fixture));
      else await workflowStep(`${fixture.surface}-persistent-knowledge-lifecycle`, () => verifyKnowledgeLifecycle(fixture, input, bytes));
    }
  }
  if (checkRoutines) {
    await step('create-disposable-webhook-routine', async () => {
      const spec = { name: routineName, prompt: routinePrompt, trigger: { type: 'webhook' }, isEnabled: true };
      const specPath = path.join(directory, 'routine.json');
      await writeFile(specPath, `${JSON.stringify(spec, null, 2)}\n`, { mode: 0o600 });
      assert.equal(await findRoutineFixture(), undefined);
      const messageId = randomUUID();
      journal.routine = { name: routineName, messageId, state: 'create-dispatched' };
      await saveJournal();
      const result = await command(['routine-create', journal.botId, '--spec', specPath, '--via-bot', '--message-id', messageId,
        '--wait', '120'], { timeoutMs: 130000 });
      const routine = await findRoutineFixture();
      assert(routine);
      assert.equal(result.routine.id, routine.id);
      assert.equal(routine.prompt, spec.prompt);
      assert.equal(routine.trigger.type, 'webhook');
      assert.equal(routine.isEnabled, true);
      Object.assign(journal.routine, { id: routine.id, state: 'created' });
      await saveJournal();
      return { catalogReadback: true, enabled: true };
    });
    for (const [operation, enabled] of [['disable', false], ['enable', true]]) {
      await step(`${operation}-disposable-routine`, async () => {
        journal.routine.state = `${operation}-dispatched`;
        await saveJournal();
        await command([`routine-${operation}`, journal.botId, journal.routine.id]);
        assert.equal((await findRoutineFixture())?.isEnabled, enabled);
        journal.routine.state = enabled ? 'enabled' : 'disabled';
        await saveJournal();
        return { catalogReadback: true, enabled };
      });
    }
    if (checkWorkflows) {
      for (const surface of ['sdk', 'cli']) await workflowStep(`${surface}-routine-inventory`, () => verifyRoutineInventory(surface));
    }
    await step('delete-disposable-routine', async () => {
      const routine = await findRoutineFixture();
      assert(routine);
      await removeRoutineFixture(routine);
      return { catalogAbsenceVerified: true };
    });
  }
  }
} catch (error) {
  report.failure = safeError(error); process.exitCode = 1;
} finally {
  await subscription?.cancel().catch(() => {});
  await watchTask?.catch(() => {});
  if (client) await step('sdk-close', async () => { await client.close(); await client.close(); return { idempotent: true }; }).catch(() => { process.exitCode = 1; });
  if (createClient && cli && journal.state !== 'planned') {
    const cleanupClient = createClient();
    const routineCleanup = journal.routine ? { routineDeletionVerified: journal.routine.state === 'deleted' } : {};
    const workflowCleanup = {};
    if (routineCleanup.routineDeletionVerified) routineCleanup.routineAbsentBeforeBotDeletion = true;
    try {
      await step('cleanup-disposable-fixture', async () => {
        const bot = (await cleanupClient.listBots({ timeoutMs: 30000 })).find(bot => bot.botId === journal.botId);
        if (bot) {
          assert.equal(bot.name, journal.name, 'Fixture ownership label must match.');
          await cleanupWorkflowAssets(cleanupClient, workflowCleanup);
          if (journal.routine && !routineCleanup.routineDeletionVerified) {
            try {
              const options = { cleanup: true };
              const routine = await findRoutineFixture(options);
              if (routine) {
                routineCleanup.routineFoundDuringCleanup = { enabled: routine.isEnabled, promptMatched: routine.prompt === routinePrompt,
                  webhookTrigger: routine.trigger.type === 'webhook', triggerFields: Object.keys(routine.trigger).length };
                await removeRoutineFixture(routine, options);
              }
              routineCleanup.routineDeletionVerified = journal.routine.state !== 'create-dispatched';
              routineCleanup.routineAbsentBeforeBotDeletion = true;
              if (routineCleanup.routineDeletionVerified) journal.routine.state = 'deleted';
            } catch (error) {
              routineCleanup.routineCleanupError = safeError(error);
            }
          }
          journal.cleanup = 'delete-intent'; await saveJournal();
          await command(['bot-delete', journal.botId], { cleanup: true });
          assert(!(await cleanupClient.listBots({ timeoutMs: 30000 })).some(bot => bot.botId === journal.botId));
        }
        if (journal.workflowAssets?.length) {
          workflowCleanup.workflowAssetDeletionVerified = journal.workflowAssets.every(asset => asset.state === 'deleted');
          if (!workflowCleanup.workflowAssetDeletionVerified) process.exitCode = 1;
        }
        const status = workflowCleanup.workflowAssetDeletionVerified === false ? 'partial' : 'passed';
        journal.cleanup = 'bot-removed'; report.cleanup = { status, remainingFixtures: 0, botDeletionVerified: true,
          ...routineCleanup, ...workflowCleanup,
          possibleStoredUploads: journal.uploadIntent ? 1 : 0, storedUploadSizeBytes: journal.fileSizeBytes ?? 0, uploadDeletionVerified: false };
        await saveJournal(); return report.cleanup;
      });
    } catch (error) {
      journal.cleanup = 'requires-review'; report.cleanup = { status: 'failed', remainingFixtures: 1, ...routineCleanup, ...workflowCleanup, ...safeError(error) }; process.exitCode = 1;
    } finally { await cleanupClient.close(); }
  } else if (journal.state === 'planned') report.cleanup = { status: 'not-needed', remainingFixtures: 0, possibleStoredUploads: 0 };
  if (installed && packedFiles) await step('verify-frozen-package', async () => {
    const hash = await installedHash(); assert.equal(hash, report.package.sourceSha256);
    report.package.installedPayloadSha256After = hash;
    return { installedPayloadUnchanged: true };
  }).catch(error => { report.failure ??= safeError(error); process.exitCode = 1; });
  clearTimeout(totalTimer); process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
  report.finishedAt = new Date().toISOString(); report.status = process.exitCode ? 'failed' : 'passed';
  journal.state = report.status; await saveJournal();
  await writeFile(reportFile, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ status: report.status, package: report.package, cleanup: report.cleanup, report: path.relative(root, reportFile), journal: path.relative(root, journalFile) }));
}
