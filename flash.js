/* ACE Music v1 Flash client: the owner's own RunPod pod, behind a small key-checking proxy, called straight
   from the browser. The key is sent only as an "Authorization: Bearer" header, and only to addresses that
   pass origin() (RunPod proxy hosts, or localhost). It is never put in a URL, a log or an error message.
   Flash's own paths are used as they are (/api/info, /api/sessions, ...). */
(function (root) {
  'use strict';

  // ---- config: the one place for these ----
  const FLASH = {
    DURATION: { min: 10, max: 600, step: 5, def: 60 },   // seconds
    POLL_MS: 1500,
    MAX_WAIT_MS: 20 * 60 * 1000,
    REQ_TIMEOUT_MS: 30000,
    MAX_RETRIES: 3,                                      // network and 5xx, GET requests only; backoff 1.5 s * 2^n
    BACKOFF_MS: 1500,
    NAME: 'ACE Music v1 Flash',
    TEXT_MAX: 4096,                                      // description + lyrics together
    ID_RE: /^[0-9a-f]{8,64}$/
  };

  class FlashError extends Error {
    constructor(message, extra) { super(message); this.name = 'FlashError'; this.refused = false; Object.assign(this, extra || {}); }
  }
  const cancelled = () => new FlashError('Cancelled.', { code: 'cancelled' });

  const sleep = (ms, signal) => new Promise((res, rej) => {
    if (signal && signal.aborted) return rej(cancelled());
    const t = setTimeout(res, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(cancelled()); }, { once: true });
  });

  /* The origin to talk to, or null. Only https RunPod proxy hosts, or localhost / 127.0.0.1 over http or https. */
  function origin(url) {
    let u;
    try { u = new URL(String(url || '').trim()); } catch (_) { return null; }
    if (u.username || u.password) return null;
    const h = u.hostname.toLowerCase();
    if (u.protocol === 'https:' && h.endsWith('.proxy.runpod.net') && h.length > '.proxy.runpod.net'.length) return u.origin;
    if ((u.protocol === 'http:' || u.protocol === 'https:') && (h === 'localhost' || h === '127.0.0.1')) return u.origin;
    return null;
  }

  const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+v)));
  // Description and lyrics share one limit.
  const textLength = (caption, lyrics) => String(caption || '').length + String(lyrics || '').length;

  /* The whitelisted body for POST /api/sessions. Nothing else is ever sent. */
  function requestBody(o) {
    const D = FLASH.DURATION;
    const body = {
      caption: String(o.caption || ''),
      lyrics: String(o.lyrics || ''),
      duration: clampInt(Number.isFinite(+o.duration) ? o.duration : D.def, D.min, D.max),
      seed: clampInt(Number.isFinite(+o.seed) ? o.seed : 0, 0, 2147483647),
      bpm: clampInt(Number.isFinite(+o.bpm) ? o.bpm : 120, 30, 300)
    };
    if (o.keyscale) body.keyscale = String(o.keyscale);
    body.timesignature = 4;
    body.language = 'en';
    body.streaming = false;
    return body;
  }

  const onLocalPage = () => typeof location === 'undefined' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname || '');
  const OFFLINE = 'Flash isn’t answering. Start the pod on RunPod, then Flash’s service and the proxy on it, or check the Flash address.';
  const KEYMSG = 'The Flash proxy refused the key. Check the Flash key in Settings against the one on the pod.';
  const CORSMSG = 'The Flash proxy is blocking this site (a browser CORS rule), or it isn’t running. Start the proxy on the pod and check the address. It always works when Randomash runs on localhost.';

  /* One request to the proxy. Returns { res, text } (or { res, bytes } for a raw read of an OK reply).
     Retries network errors only when opts.noRetry is not set. Throws FlashError code no_url | key | offline | cors | cancelled. */
  async function request(base, key, path, opts) {
    opts = opts || {};
    const o = origin(base);
    if (!o) throw new FlashError('Set your Flash address first (https://<pod-id>-8002.proxy.runpod.net).', { code: 'no_url' });
    if (!key) throw new FlashError('Add your Flash key first.', { code: 'key' });
    const headers = { Authorization: 'Bearer ' + key };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    for (let attempt = 0; ; attempt++) {
      const ac = new AbortController(), timeout = opts.timeout || FLASH.REQ_TIMEOUT_MS;
      const timer = setTimeout(() => ac.abort(new Error('timeout')), timeout);
      const onAbort = () => ac.abort(opts.signal.reason);
      if (opts.signal) { if (opts.signal.aborted) { clearTimeout(timer); throw cancelled(); } opts.signal.addEventListener('abort', onAbort, { once: true }); }
      let err = null;
      try {
        const res = await fetch(o + path, {
          method: opts.method || 'GET', headers, signal: ac.signal, redirect: 'error',
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
        });
        if (opts.raw && res.ok) return { res, bytes: new Uint8Array(await res.arrayBuffer()) };
        return { res, text: await res.text() };
      } catch (e) { err = e; }
      finally { clearTimeout(timer); if (opts.signal) opts.signal.removeEventListener('abort', onAbort); }
      if (opts.signal && opts.signal.aborted) throw cancelled();
      // A TypeError from a page that is not on localhost is typically the proxy's CORS rule (or no proxy): retrying cannot help.
      if (err instanceof TypeError && !onLocalPage()) throw new FlashError(CORSMSG, { code: 'cors' });
      // noRetry: a POST that starts a song. If the request reached Flash, a retry would start a second song.
      if (opts.noRetry || attempt >= FLASH.MAX_RETRIES) throw new FlashError(OFFLINE, { code: 'offline' });
      await sleep(FLASH.BACKOFF_MS * 2 ** attempt, opts.signal);
    }
  }

  // The reason in an unwrapped error body: { detail } (FastAPI), { error } or { message }, as text.
  function reasonOf(j) {
    if (!j || typeof j !== 'object' || Array.isArray(j)) return '';
    for (const k of ['detail', 'error', 'message']) {
      const v = j[k];
      if (typeof v === 'string' && v) return v;
      if (v && typeof v === 'object') return JSON.stringify(v);
    }
    return '';
  }

  /* One JSON call, with 5xx retries for GETs. Returns the parsed reply. */
  async function call(base, key, path, opts) {
    opts = opts || {};
    for (let attempt = 0; ; attempt++) {
      const { res, text } = await request(base, key, path, opts);
      if (res.status === 401 || res.status === 403) throw new FlashError(KEYMSG, { code: 'key' });
      if (res.status >= 500 && !opts.noRetry && attempt < FLASH.MAX_RETRIES) { await sleep(FLASH.BACKOFF_MS * 2 ** attempt, opts.signal); continue; }
      let j;
      try { j = JSON.parse(text); } catch (_) {
        // A stopped pod answers with HTML; a proxy error page is not JSON either.
        if (!res.ok && res.status !== 502 && res.status !== 503 && res.status !== 504 && text && text.length < 300 && !/</.test(text))
          throw new FlashError('Flash answered HTTP ' + res.status + ': ' + text.trim().slice(0, 200), { code: 'tool_error', status: res.status });
        throw new FlashError(OFFLINE, { code: 'offline' });
      }
      if (!res.ok) {
        const said = reasonOf(j);
        throw new FlashError('Flash answered HTTP ' + res.status + (said ? ': ' + said.slice(0, 300).trim() : '') + (/[.!?]$/.test(said) ? '' : '.'), { code: 'tool_error', status: res.status, detail: said });
      }
      return j;
    }
  }

  // Whatever the service says about itself, read loosely.
  function summarize(info) {
    if (!info || typeof info !== 'object' || Array.isArray(info)) return 'online';
    // Real ACE Music v1 Flash reply (checked on the pod): readiness ready|warming|failed,
    // flash_precision, lm_backend, audio_backend, busy, queued[], running[].
    if (typeof info.readiness === 'string') {
      const ready = { ready: 'ready', warming: 'warming up (first start can take 20 min)', failed: 'models failed to load' }[info.readiness] || info.readiness;
      const bits = [ready.slice(0, 60)];
      for (const k of ['flash_precision', 'lm_backend', 'audio_backend'])
        if (typeof info[k] === 'string' && info[k]) bits.push(info[k].slice(0, 20));
      if (info.busy === true) bits.push('busy');
      const q = Array.isArray(info.queued) ? info.queued.length : 0;
      if (q) bits.push(q + ' queued');
      return bits.join(' · ');
    }
    const bits = [];
    for (const k of ['name', 'service', 'model', 'model_name', 'version', 'lm_model', 'dit_model']) {
      const v = info[k];
      if ((typeof v === 'string' && v) || typeof v === 'number') bits.push(String(v));
    }
    return bits.length ? [...new Set(bits)].join(' · ').slice(0, 200) : 'online';
  }

  /* Online check: GET /api/info. Returns { online: true, summary }. */
  async function status(base, key) {
    const info = await call(base, key, '/api/info', { timeout: 15000 });
    return { online: true, summary: summarize(info) };
  }

  const clock = ms => { const s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  // A field of an event, read from the event itself or from a nested data object.
  const field = (e, k) => e && e[k] != null ? e[k] : e && e.data && typeof e.data === 'object' && e.data[k] != null ? e.data[k] : undefined;

  /* Generate one song. opts: { base, key, body, signal, onStatus(text) }.
     Returns { bytes, mime, text, seedSent, model, seed }. */
  async function generate(opts) {
    const say = opts.onStatus || (() => {});
    const t0 = Date.now(), sig = opts.signal, body = opts.body || {};
    if (textLength(body.caption, body.lyrics) > FLASH.TEXT_MAX)
      throw new FlashError('The description and lyrics are over ' + FLASH.TEXT_MAX + ' characters together. Shorten them.', { code: 'too_long' });
    say('Sending the request to Flash…');
    // Sent once, never retried: a retry after a lost reply would start a second song.
    const made = await call(opts.base, opts.key, '/api/sessions', { method: 'POST', body, signal: sig, noRetry: true });
    const id = made && made.id;
    if (typeof id !== 'string' || !FLASH.ID_RE.test(id)) throw new FlashError('Flash did not return a valid session id.', { code: 'tool_error' });
    let seed = made.options && made.options.seed != null ? made.options.seed : body.seed;
    const stop = () => request(opts.base, opts.key, '/api/sessions/' + id + '/stop', { method: 'POST', body: {}, timeout: 10000, noRetry: true }).catch(() => {});
    let since = 0, stage = '', lastErr = '', st = String(made.status || '');
    try {
      for (;;) {
        if (Date.now() - t0 > FLASH.MAX_WAIT_MS) {
          await stop();
          throw new FlashError('Flash did not finish within ' + Math.round(FLASH.MAX_WAIT_MS / 60000) + ' minutes. Check the pod on RunPod.', { code: 'timeout' });
        }
        const d = await call(opts.base, opts.key, '/api/sessions/' + id + '/events?since=' + since + '&progress=1', { signal: sig }) || {};
        for (const e of Array.isArray(d.events) ? d.events : []) {
          if (!e || typeof e !== 'object') continue;
          if (Number.isFinite(+e.seq) && +e.seq > since) since = +e.seq;
          const kind = String(e.event || '');
          if (kind === 'status') { const s = field(e, 'seed'); if (s != null && Number.isFinite(+s)) seed = +s; }
          else if (kind === 'lm_progress') { const sg = field(e, 'stage'); if (typeof sg === 'string') stage = sg; }
          else if (kind === 'dit' || kind === 'decoder') stage = 'music';
          else if (kind === 'error') lastErr = String(field(e, 'message') || lastErr || '');
        }
        if (typeof d.status === 'string') st = d.status;
        if (st === 'complete') break;
        if (st === 'failed') throw new FlashError(String(lastErr || 'Flash reported that the song failed.').slice(0, 500), { code: 'tool_error' });
        if (st === 'stopped') throw new FlashError('The song was stopped.', { code: 'stopped' });
        const p = d.progress && typeof d.progress === 'object' ? d.progress : null, el = clock(Date.now() - t0);
        if (st === 'created' || st === 'queued') say('Queued on Flash…');
        else if (p && +p.total > 0 && (p.stage === 'music' || p.stage === 'dit' || p.stage === 'first_window' || stage === 'music'))
          say('Making the music… ' + Math.min(100, Math.round(+p.current / +p.total * 100)) + '% · ' + el);
        else if (stage === 'plan') say('Writing the plan… ' + el);
        else if (stage === 'abc') say('Writing the score… ' + el);
        else say('Making the music… ' + el);
        await sleep(FLASH.POLL_MS, sig);
      }
      say('Downloading the song from Flash…');
      const r = await request(opts.base, opts.key, '/api/sessions/' + id + '/mp3', { raw: true, timeout: 120000, signal: sig });
      if (r.res.status === 401 || r.res.status === 403) throw new FlashError(KEYMSG, { code: 'key' });
      if (!r.res.ok || !r.bytes || !r.bytes.length) throw new FlashError('Flash could not send the audio (HTTP ' + r.res.status + ').', { code: 'tool_error' });
      const ct = (r.res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      return { bytes: r.bytes, mime: /^audio\//.test(ct) ? ct : 'audio/mpeg', text: '', seedSent: true, model: FLASH.NAME, seed };
    } catch (e) {
      if (e && e.code === 'cancelled') await stop();   // best effort: end the song early
      throw e;
    }
  }

  const api = { FLASH, FlashError, origin, requestBody, textLength, request, call, status, summarize, generate, clock };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Flash = api;
})(typeof self !== 'undefined' ? self : this);
