// A simple Telegram client (sending messages only) that replaces the node-telegram-bot-api library (removed 7 Nov 2026 because of known
// vulnerabilities in the abandoned `request` chain). It uses the fetch built into Node, with no external library.
// The error contract matches the old library so the reliable-sending logic in telegram.js (isTransient / retryAfterMs) stays as it is:
//   EFATAL    = network/DNS/timeout failure (transient)
//   EPARSE    = reply is not JSON (transient)
//   ETELEGRAM = Telegram replied with an error; err.response.statusCode and err.response.body (contains parameters.retry_after on 429)
class TelegramApiError extends Error {
  constructor(code, message, response) {
    super(`${code}: ${message}`);
    this.name = 'TelegramApiError';
    this.code = code;
    if (response) this.response = response;
  }
}

// timeoutMs: a number or a function returning a number (telegram.js passes the same value as telegram.attemptTimeoutMs, so the request is actually cancelled at the timeout instead of hanging). There is no default value here.
function createBot(token, { baseUrl = 'https://api.telegram.org', timeoutMs } = {}) {
  const attemptMs = () => Number(typeof timeoutMs === 'function' ? timeoutMs() : timeoutMs);
  // The token must never appear in any error message or log
  const redact = (s) => (token ? String(s).split(String(token)).join('***') : String(s));

  async function call(method, payload) {
    const controller = new AbortController();
    const ms = attemptMs();
    if (!(ms > 0)) throw new TelegramApiError('EFATAL', 'request timeout is not set');
    const timer = setTimeout(() => controller.abort(), ms);
    let res;
    try {
      res = await fetch(`${baseUrl}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      const cause = err && err.cause && (err.cause.code || err.cause.message);
      const reason = err && err.name === 'AbortError' ? `timeout after ${ms}ms` : (cause || err.message || 'network error');
      throw new TelegramApiError('EFATAL', redact(reason));
    } finally {
      clearTimeout(timer);
    }
    let body;
    try {
      body = await res.json();
    } catch (err) {
      throw new TelegramApiError('EPARSE', `HTTP ${res.status} reply is not JSON`, { statusCode: res.status, body: null });
    }
    if (!body || body.ok !== true) {
      throw new TelegramApiError('ETELEGRAM', `${res.status} ${redact((body && body.description) || '')}`.trim(), { statusCode: res.status, body });
    }
    return body.result;
  }

  return {
    sendMessage: (chatId, text, options = {}) => call('sendMessage', { chat_id: chatId, text, ...options }),
  };
}

module.exports = { createBot };