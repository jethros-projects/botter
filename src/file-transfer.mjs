import { constants as fsConstants } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const HARD_MAX_BYTES = 512 * 1024 * 1024;
export const CHUNK_BYTES = 4 * 1024 * 1024; // The desktop's server-read limit.

export const MIME_TYPES = new Map(Object.entries({
  '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json',
  '.csv': 'text/csv', '.pdf': 'application/pdf', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.html': 'text/html',
  '.zip': 'application/zip', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4',
}));

export function fail(code, message) {
  const error = new Error(message);
  error.name = 'AttachmentError';
  error.code = code;
  return error;
}

export function boundedInteger(value, fallback, min, max, label) {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw fail('INVALID_OPTION', `${label} must be an integer between ${min} and ${max}.`);
  }
  return n;
}

export function byteCount(value, label) {
  if (typeof value !== 'number' && typeof value !== 'bigint' &&
      !(typeof value === 'string' && /^\d+$/.test(value))) {
    throw fail('INVALID_RESPONSE', `The server returned an invalid ${label}.`);
  }
  return boundedInteger(value, undefined, 0, Number.MAX_SAFE_INTEGER, label);
}

export function ensureNotAborted(signal) { signal?.throwIfAborted(); }

export function settings(options) {
  const maxBytes = boundedInteger(options.maxBytes, DEFAULT_MAX_BYTES, 0, HARD_MAX_BYTES, 'maxBytes');
  const timeoutMs = boundedInteger(options.timeoutMs, 60000, 1, 120000, 'timeoutMs');
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw fail('FETCH_UNAVAILABLE', 'Node.js 20 or newer is required.');
  return { maxBytes, timeoutMs, fetchImpl, signal: options.signal };
}

export function rpcOptions(config) { return { signal: config.signal, timeoutMs: config.timeoutMs }; }

// Bot knowledge storage uses opaque keys. Preserve the path exactly as provided
// so the caller can match it against the server's signed read for this bot.
export function knowledgeStoragePath(value, code = 'INVALID_REMOTE_PATH') {
  if (typeof value !== 'string' || !value.trim() || value.length > 8192 || /[\\\x00-\x1f\x7f]/.test(value)
    || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')
    || value.split('/').some(part => part === '.' || part === '..')) {
    throw fail(code, 'Use a knowledge file path returned by Grok Bot.');
  }
  return value;
}

function signedUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw fail('INVALID_STORAGE_URL', 'The server did not return a valid signed storage URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw fail('INVALID_STORAGE_URL', 'Signed storage URLs must use HTTPS without embedded credentials or fragments.');
  }
  return url.href;
}

function requestSignal(config) {
  const timeout = AbortSignal.timeout(config.timeoutMs);
  return config.signal ? AbortSignal.any([config.signal, timeout]) : timeout;
}

async function storageFetch(config, url, init) {
  ensureNotAborted(config.signal);
  const validatedUrl = signedUrl(url);
  try {
    return await config.fetchImpl(validatedUrl, {
      ...init, credentials: 'omit', redirect: 'error', signal: requestSignal(config),
    });
  } catch {
    ensureNotAborted(config.signal);
    // Avoid exposing signed URL query credentials in low-level network errors.
    throw fail('STORAGE_NETWORK_ERROR', 'The signed storage request failed or timed out. Retry the transfer.');
  }
}

async function cancelBody(response) { try { await response?.body?.cancel(); } catch { /* Already consumed. */ } }

function uploadHeaders(target, size) {
  if (target?.headers !== undefined && (!target.headers || typeof target.headers !== 'object' || Array.isArray(target.headers))) {
    throw fail('INVALID_RESPONSE', 'The server returned invalid signed upload headers.');
  }
  const headers = new Headers();
  for (const [key, value] of Object.entries(target?.headers ?? {})) {
    const lower = key.toLowerCase();
    if (['authorization', 'proxy-authorization', 'cookie', 'host', 'connection', 'transfer-encoding'].includes(lower)) {
      throw fail('UNSAFE_STORAGE_HEADER', 'The signed upload target requested a forbidden credential or transport header.');
    }
    if (typeof value !== 'string' || /[\r\n]/.test(value)) throw fail('INVALID_RESPONSE', 'Invalid signed upload header value.');
    if (lower === 'content-length') {
      if (value !== String(size)) throw fail('SIZE_MISMATCH', 'The signed upload target expects a different byte count.');
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

export function expired(value) {
  return value !== undefined && byteCount(value, 'expiry') > 0 && Number(value) <= Date.now();
}

export async function put(config, target, bytes) {
  if (!target || expired(target.expiresAtMs)) {
    throw fail('UPLOAD_EXPIRED', 'The signed upload target is missing or expired. Retry the upload.');
  }
  const response = await storageFetch(config, target.url, {
    method: 'PUT', headers: uploadHeaders(target, bytes.length), body: bytes,
  });
  await cancelBody(response);
  if (!response.ok) throw fail('STORAGE_HTTP_ERROR', `Signed upload returned HTTP ${response.status}. Retry the upload.`);
}

export async function readInput(filePath, maxBytes, signal) {
  ensureNotAborted(signal);
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0')) throw fail('INVALID_FILE', 'Specify a local file path.');
  const fileName = path.basename(filePath);
  if (!fileName || fileName.length > 255 || /[\\/\0\r\n]/.test(fileName)) throw fail('INVALID_FILE', 'Attachment file names must be 1–255 characters without separators.');
  let handle;
  try {
    handle = await fs.open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const before = await handle.stat();
    if (!before.isFile()) throw fail('INVALID_FILE', 'Only regular files can be uploaded.');
    if (before.size > maxBytes) throw fail('FILE_TOO_LARGE', `The file exceeds maxBytes (${maxBytes}).`);
    const bytes = Buffer.alloc(byteCount(before.size, 'file size'));
    let offset = 0;
    while (offset < bytes.length) {
      ensureNotAborted(signal);
      const { bytesRead } = await handle.read(bytes, offset, Math.min(CHUNK_BYTES, bytes.length - offset), offset);
      if (!bytesRead) throw fail('FILE_CHANGED', 'The local file changed while being read. Retry with a stable file.');
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw fail('FILE_CHANGED', 'The local file changed while being read. Retry with a stable file.');
    }
    return { fileName, bytes };
  } catch (error) {
    if (error.code === 'ELOOP') throw fail('INVALID_FILE', 'Upload a regular file, not a symbolic link.');
    throw error;
  } finally { await handle?.close(); }
}

export async function writeBytes(handle, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
    if (!bytesWritten) throw fail('WRITE_FAILED', 'The destination stopped accepting bytes.');
    offset += bytesWritten;
  }
}

export async function downloadStore(config, read, handle, digest) {
  const totalSize = byteCount(read.sizeBytes ?? 0, 'attachment size');
  if (totalSize > config.maxBytes) throw fail('FILE_TOO_LARGE', `The attachment exceeds maxBytes (${config.maxBytes}).`);
  if (expired(read.expiresAtMs)) throw fail('DOWNLOAD_EXPIRED', 'The signed attachment URL expired. Retry the download.');
  const response = await storageFetch(config, read.url, { method: 'GET', headers: {} });
  if (response.status !== 200) {
    await cancelBody(response);
    throw fail('STORAGE_HTTP_ERROR', `Signed download returned HTTP ${response.status}. Retry the download.`);
  }
  const declared = response.headers.get('content-length');
  if (declared !== null && byteCount(declared, 'Content-Length') !== totalSize) {
    await cancelBody(response);
    throw fail('SIZE_MISMATCH', 'Storage Content-Length differs from the resolved attachment size.');
  }
  let received = 0;
  try {
    if (response.body) {
      for await (const chunk of response.body) {
        ensureNotAborted(config.signal);
        const bytes = Buffer.from(chunk);
        received += bytes.length;
        if (received > totalSize || received > config.maxBytes) throw fail('SIZE_MISMATCH', 'The signed download exceeded its declared size.');
        digest.update(bytes);
        await writeBytes(handle, bytes);
      }
    }
  } catch (error) { await cancelBody(response); throw error; }
  if (received !== totalSize) throw fail('SIZE_MISMATCH', 'The signed download ended before the declared byte count.');
  return { sizeBytes: received, contentType: read.contentType || 'application/octet-stream', via: 'store' };
}

export function fileMimeType(fileName, override) {
  const mimeType = override ?? MIME_TYPES.get(path.extname(fileName).toLowerCase()) ?? 'application/octet-stream';
  if (typeof mimeType !== 'string' || !/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(mimeType)) {
    throw fail('INVALID_OPTION', 'mimeType must be a MIME type without parameters.');
  }
  return mimeType;
}

export async function publishDownload(config, destination, overwrite, write) {
  if (typeof destination !== 'string' || !destination || destination.includes('\0')) {
    throw fail('INVALID_DESTINATION', 'Specify a local destination file.');
  }
  const output = path.resolve(destination);
  let existing;
  try { existing = await fs.lstat(output); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (existing && (!overwrite || !existing.isFile())) {
    throw fail('DESTINATION_EXISTS', 'The destination exists. Choose another path or explicitly set overwrite:true for a regular file.');
  }
  const temporary = path.join(path.dirname(output), '.' + path.basename(output) + '.grok-' + randomUUID() + '.partial');
  let handle, created = false;
  try {
    handle = await fs.open(temporary, 'wx', 0o600);
    created = true;
    const digest = createHash('sha256');
    const metadata = await write(handle, digest);
    ensureNotAborted(config.signal);
    await handle.sync();
    ensureNotAborted(config.signal);
    await handle.close();
    handle = undefined;
    ensureNotAborted(config.signal);
    if (overwrite) await fs.rename(temporary, output);
    else await fs.link(temporary, output); // Atomic no-clobber even if a file appeared after lstat.
    return { output, metadata, sha256: digest.digest('hex') };
  } catch (error) {
    if (error.code === 'EEXIST') throw fail('DESTINATION_EXISTS', 'The destination appeared during download; it was not overwritten.');
    throw error;
  } finally {
    await handle?.close();
    if (created) await fs.rm(temporary, { force: true });
  }
}
