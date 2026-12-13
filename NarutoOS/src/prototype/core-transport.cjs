// A connection carries one UTF-8 JSON line. The LF consumes one byte of the
// frame budget. Keep the same reader in the Electron Host and Node tools.
const net = require('net');
const { existsSync } = require('fs');
const { TextDecoder } = require('util');
const catalog = require('../shared/messages.json');

const REQUEST_LIMIT = 256 * 1024;
const RESPONSE_LIMIT = 8 * 1024 * 1024;

// Business replies can contain OS-looking error codes. Only a local failure
// before connect, or a missing first-run token and socket, permits a launch.
function mayStartCore(error, tokenFile, socketPath) {
  if (!error) return false;
  if (error.syscall === 'connect' && error.coreConnectFailed === true) {
    return error.code === 'ENOENT' || error.code === 'ECONNREFUSED';
  }
  return !!tokenFile && !!socketPath && error.syscall === 'open' && error.code === 'ENOENT' && error.path === tokenFile &&
    !existsSync(tokenFile) && !existsSync(socketPath);
}

function failure(code, key = 'ui.invalid_response') {
  return Object.assign(new Error(catalog[key]['zh-CN']), { code, messageKey: key });
}

function decodeJSON(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw failure('ERR_CORE_ENCODING'); }
  // Never surface a parser diagnostic that could include part of a credential.
  try { return JSON.parse(text); }
  catch { throw failure('ERR_CORE_JSON'); }
}

function exchange(socketPath, request, timeout) {
  const line = JSON.stringify({ ...request, responseLimit: RESPONSE_LIMIT }) + '\n';
  if (Buffer.byteLength(line) > REQUEST_LIMIT) {
    throw Object.assign(failure('ERR_CORE_SIZE', 'ui.message_too_large'), { unsent: true });
  }
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    const parts = [];
    let size = 0;
    let connected = false;
    let settled = false;
    const timer = setTimeout(() => finish(failure('ERR_CORE_TIMEOUT', 'error.coreTimeout')), timeout);
    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    }
    function closed() {
      if (settled) return;
      if (!size) return finish(failure('ERR_CORE_CLOSED', 'error.coreClosed'));
      try { decodeJSON(Buffer.concat(parts, size)); }
      catch { return finish(failure('ERR_CORE_TRUNCATED')); }
      finish(failure('ERR_CORE_MISSING_LF'));
    }
    socket.once('connect', () => {
      connected = true;
      if (!settled) socket.write(line);
    });
    socket.on('data', chunk => {
      if (settled) return;
      const lf = chunk.indexOf(10);
      const part = lf < 0 ? chunk : chunk.subarray(0, lf);
      size += part.length;
      if (size >= RESPONSE_LIMIT) return finish(failure('ERR_CORE_SIZE', 'ui.message_too_large'));
      parts.push(part);
      if (lf < 0) return;
      try { finish(null, decodeJSON(Buffer.concat(parts, size))); }
      catch (error) { finish(error); }
    });
    socket.on('error', error => {
      if (!connected && error.syscall === 'connect') error.coreConnectFailed = true;
      finish(error);
    });
    socket.once('end', closed);
    socket.once('close', closed);
  });
}

async function requestCore(socketPath, request, { timeout = 3000, msg } = {}) {
  try {
    const reply = await exchange(socketPath, request, timeout);
    if (reply?.ok === false) {
      const fallback = failure('ERR_CORE_REFUSED', 'ui.core_did_not_accept_the_request');
      const detail = (msg && reply.messageRef) || reply.message;
      if (typeof detail !== 'string' || !detail) throw fallback;
      throw Object.assign(new Error(detail), { code: reply.code || fallback.code });
    }
    if (reply?.ok !== true || !reply.value || typeof reply.value !== 'object' || Array.isArray(reply.value)) {
      throw failure('ERR_CORE_RESPONSE');
    }
    return reply.value;
  } catch (error) {
    if (msg && error.messageKey) error.message = msg(error.messageKey);
    throw error;
  }
}

module.exports = { REQUEST_LIMIT, RESPONSE_LIMIT, decodeJSON, requestCore, mayStartCore };
