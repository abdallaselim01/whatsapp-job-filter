// This module sends the ad text to the chain of AI providers (order and models in ai_chain.json, keys from .env: see aiChain.js)
// and returns a structured evaluation: a list of listings, each with its own decision + the provider/model that actually replied.

const { buildPrompt } = require('./promptLoader');
const { createAiChain, defaultPaths } = require('./aiChain');
const settings = require('./settings');

const chain = createAiChain({
  ...defaultPaths(),
  notify: (text) => require('./telegram').sendSystemMessage(text),
});

// Failure logic (since 11 Oct 2026): one attempt per tier; if it fails we move immediately to the next one without waiting.
// A retry happens only after the whole chain is exhausted (ai.chainPasses passes), and after that technical_failure. All numbers come from settings.json.

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractSafeJSON(text) {
  try {
    const match = text.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    if (match) {
      return JSON.parse(match[0]);
    }
    return JSON.parse(text);
  } catch (error) {
    throw new Error('Failed to parse the JSON from the model: ' + text.slice(0, 50));
  }
}

// When the quota returns: from the retry-after header (Groq and others), or from retryDelay / "retry in" inside the Gemini response body
function parseRetryAfterMs(headers, body) {
  const h = Number(headers && headers.get && headers.get('retry-after'));
  if (Number.isFinite(h) && h > 0) return h * 1000;
  const m = String(body).match(/"retryDelay"\s*:\s*"([\d.]+)s"/i) || String(body).match(/retry in ([\d.]+)\s*s/i);
  return m ? Number(m[1]) * 1000 : 0;
}

// Groq duration format in quota headers: "7.66s", "2m59.56s" or "120ms"
function parseDurationMs(text) {
  const unit = { h: 3600000, m: 60000, s: 1000, ms: 1 };
  return [...String(text || '').matchAll(/([\d.]+)(ms|h|m|s)/g)].reduce((sum, m) => sum + Number(m[1]) * unit[m[2]], 0);
}

function tokenQuota(headers, usage) {
  const raw = headers && headers.get && headers.get('x-ratelimit-remaining-tokens');
  if (raw === null || raw === undefined || raw === '') return null;
  return { remaining: Number(raw), needed: Number(usage && usage.total_tokens) || 0, resetMs: parseDurationMs(headers.get('x-ratelimit-reset-tokens')) };
}

function quotaScope(body) {
  const b = String(body);
  if (/PerDay|per day|\(TPD\)|\(RPD\)/i.test(b)) return 'day';
  if (/PerMinute|per minute|\(TPM\)|\(RPM\)/i.test(b)) return 'minute';
  return null;
}

async function attemptEvaluation(messageText, tier) {
  const kind = tier.kind;
  const model = tier.model;

  const url =
    kind === 'gemini'
      ? `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`
      : tier.url;

  const headers =
    kind === 'gemini'
      ? { 'Content-Type': 'application/json', 'x-goog-api-key': tier.apiKey }
      : { 'Content-Type': 'application/json', Authorization: `Bearer ${tier.apiKey}` };

  let requestPayload;
  if (kind === 'gemini') {
    requestPayload = {
      contents: [{ parts: [{ text: buildPrompt(messageText) }] }],
      generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
    };
  } else {
    requestPayload = {
      model,
      messages: [{ role: 'user', content: buildPrompt(messageText) }],
      temperature: 0.1,
      response_format: { type: 'json_object' },
    };
  }

  const body = JSON.stringify(requestPayload);

  const controller = new AbortController();
  const timeoutMs = settings.get('ai.requestTimeoutMs');
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errBody = await response.text();
      const err = new Error(`HTTP ${response.status}: ${errBody.slice(0, 200)}`);
      err.status = response.status;
      err.retryAfterMs = parseRetryAfterMs(response.headers, errBody);
      err.quotaScope = quotaScope(errBody);
      throw err;
    }

    const data = await response.json();

    let rawText = '';
    if (kind === 'gemini') {
      rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    } else {
      rawText = data?.choices?.[0]?.message?.content;
    }

    if (!rawText) {
      throw new Error(`Unexpected API response structure (it may have been blocked for safety): ${JSON.stringify(data).slice(0, 150)}`);
    }

    const parsed = extractSafeJSON(rawText.trim());

    if (!parsed || !Array.isArray(parsed.listings) || parsed.listings.length === 0) {
      return { listings: [{ is_job_post: true, decision: "Unclear", reason: "Failed to extract the evaluation from the AI", excerpt: messageText }] };
    }

    return { ...parsed, quota: tokenQuota(response.headers, data.usage) };
  } catch (error) {
    clearTimeout(timeoutId);
    if (error.name === 'AbortError') {
      throw new Error(`Connection timed out (${timeoutMs / 1000} seconds) and the provider did not respond.`);
    }
    throw error;
  }
}

// A single attempt only on this tier (no retry and no waiting). Any failure is thrown immediately and evaluateJobPost moves to the next tier.
async function tryTier(messageText, tier) {
  try {
    const startedAt = Date.now();
    const result = await attemptEvaluation(messageText, tier);
    console.log(`   ⏱️ replied in ${Date.now() - startedAt} ms${result.quota ? ` (${result.quota.needed} tokens, remaining ${result.quota.remaining})` : ''}`);
    chain.reportSuccess(tier, result.quota);
    return result;
  } catch (err) {
    console.error(`⚠️  Failed (${tier.label} - ${tier.model}):`, err.message);
    chain.reportFailure(tier, err);
    throw err;
  }
}

// A tier that fails with a permanent error (daily quota/balance exhausted, wrong key 401/403, model not found 404) is pointless to retry in the retry passes for the same ad.
function isPermanentFailure(err) {
  return [401, 402, 403, 404].includes(err.status) || err.quotaScope === 'day';
}

async function evaluateJobPost(messageText) {
  let lastError = null;
  const skipTiers = new Set();
  const maxPasses = settings.get('ai.chainPasses');

  for (let pass = 1; pass <= maxPasses; pass++) {
    let triedAny = false;
    let sawPerMinuteLimit = false;
    const tiers = chain.usable();

    for (let i = 0; i < tiers.length; i++) {
      const tier = tiers[i];
      if (skipTiers.has(tier.id)) {
        continue;
      }
      triedAny = true;
      try {
        const result = await tryTier(messageText, tier);
        return {
          technical_failure: false,
          listings: result.listings,
          answeredBy: `${tier.label} - ${tier.model}`
        };
      } catch (err) {
        lastError = err;
        if (err.status === 429 && err.quotaScope !== 'day') sawPerMinuteLimit = true;
        if (isPermanentFailure(err)) skipTiers.add(tier.id);

        const nextTier = tiers[i + 1];
        if (nextTier) {
          console.log(`   ↳ 🔀 automatic switch to ${nextTier.label}...`);
        }
      }
    }

    // The whole chain failed in this pass: if passes remain we retry from the start of the chain after a short pause
    if (!triedAny || pass === maxPasses) break;
    // Per-minute limit: wait only until the first key frees up (at least one second), not the full pause
    const pauseMs = sawPerMinuteLimit
      ? Math.min(settings.get('ai.passPauseRateLimitMs'), Math.max(1000, chain.msUntilFree()))
      : settings.get('ai.passPauseMs');
    console.log(`   ↻ the whole chain failed (pass ${pass}/${maxPasses}) - retrying from the start of the chain after ${pauseMs / 1000} seconds...`);
    await sleep(pauseMs);
  }

  return {
    technical_failure: true,
    listings: [],
    failureReason: 'All evaluation attempts failed on every available tier: ' + (lastError ? lastError.message : 'Unknown Error'),
    answeredBy: null,
  };
}

function getPrimaryModelInfo() {
  const first = chain.tiers()[0];
  return first ? { provider: first.provider, label: first.label, model: first.model } : { provider: null, label: 'no key', model: null };
}

module.exports = { evaluateJobPost, getPrimaryModelInfo };