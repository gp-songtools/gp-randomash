/* Lyria 3 client (Gemini API, generateContent), called straight from the browser.
   The key is sent only in the x-goog-api-key header to Google, never in a URL or log. */
(function (root) {
  'use strict';

  // ---- config: the one place to change model, endpoint and pricing ----
  const LYRIA = {
    /* Length options. `ids` are tried in order: the next one is used only if Google answers
       404 (model not found), so a renamed or retired preview model doesn't break the app.
       Prices are per generated output (not per second), from ai.google.dev/gemini-api/docs/pricing. */
    LENGTHS: {
      clip: { label: 'Clip', detail: '30 seconds', ids: ['lyria-3-clip-preview'], costUsd: 0.04, promptLength: '30 seconds' },
      full: { label: 'Full song', detail: 'about 2–3 minutes', ids: ['lyria-3.5', 'lyria-3-pro-preview'], costUsd: 0.08,
              promptLength: 'full-length song with a clear intro and ending' },
      /* Lyria 4 (Interactions API, background mode): about 45 s to 5 min, no seed. Stems are edits of the mix
         ("isolate only the drums"), so they come from the same recording and line up. Docs read 2026-12-19. */
      song4: { label: 'Lyria 4 song', detail: 'up to 5 minutes', ids: ['lyria-4'], costUsd: 0.10, api: 'interactions',
               promptLength: 'full-length song of about 3 minutes with a clear intro and ending' }
    },
    DEFAULT_LENGTH: 'clip',
    API: 'https://generativelanguage.googleapis.com/v1beta/',
    MAX_RETRIES: 3,                         // retries after the first try, for transient errors only
    BACKOFF_MS: 1500,                       // 1.5 s, 3 s, 6 s (+ jitter)
    TIMEOUT_MS: 180000,
    SEND_SEED: true,                        // dropped automatically if the API rejects the seed field
    // Lyria 4: POST /interactions starts a song (never retried: each one is billed), GET polls it.
    // No Api-Revision header: Google's CORS check refuses it from a browser (seen 2026-12-20), so the request is never sent.
    MIME4: 'audio/mp3',                     // the live API refuses 'audio/mpeg' (seen 2026-12-19), whatever the docs show
    POLL_MS: 5000,
    MAX_WAIT_MS: 15 * 60 * 1000,
    KEEP_DAYS: 55                           // Google keeps a Lyria 4 interaction this long (paid tier); after that previous_interaction_id fails
  };

  class LyriaError extends Error {
    constructor(msg, extra) { super(msg); Object.assign(this, extra || {}); }
  }

  const TRANSIENT = new Set([408, 429, 500, 502, 503, 504]);
  const BLOCK_REASONS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY', 'OTHER']);
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function requestBody(prompt, seed, withSeed) {
    const body = { contents: [{ role: 'user', parts: [{ text: prompt }] }] };
    if (withSeed && Number.isFinite(seed)) body.generationConfig = { seed: seed | 0 };
    return body;
  }

  // Pull audio and any text out of a generateContent response. Accepts camelCase and snake_case.
  function parseResponse(data) {
    const pf = data.promptFeedback || data.prompt_feedback;
    if (pf && (pf.blockReason || pf.block_reason)) {
      const why = pf.blockReason || pf.block_reason;
      throw new LyriaError(refusalText(why, pf.blockReasonMessage || pf.block_reason_message), { refused: true, reason: why });
    }
    const cand = (data.candidates || [])[0];
    const parts = (cand && cand.content && cand.content.parts) || [];
    const audio = [], text = [];
    for (const p of parts) {
      const d = p.inlineData || p.inline_data;
      if (d && d.data) audio.push({ mime: d.mimeType || d.mime_type || 'audio/mpeg', b64: d.data });
      else if (p.text) text.push(p.text);
    }
    if (!audio.length) {
      const fr = cand && (cand.finishReason || cand.finish_reason);
      if (!cand || BLOCK_REASONS.has(fr))
        throw new LyriaError(refusalText(fr || 'NO_CANDIDATE', cand && cand.finishMessage, text.join(' ')), { refused: true, reason: fr || 'NO_CANDIDATE' });
      throw new LyriaError('The model answered without audio' + (text.length ? ': ' + text.join(' ').slice(0, 400) : '.'), { refused: true, reason: fr || 'NO_AUDIO' });
    }
    return { audio: audio[0], extraAudio: audio.slice(1), text: text.join('\n').trim(), finishReason: cand.finishReason || cand.finish_reason || '' };
  }

  function refusalText(reason, msg, modelText) {
    if (reason === 'RECITATION') {
      return 'Lyria withheld the generated audio because it may resemble an existing work. Edit the Lyria prompt to describe an original groove, instrumentation, and arrangement. Leave out song titles, artist names, and recognizable hooks.';
    }
    const base = {
      SAFETY: 'The safety filter blocked this prompt.',
      PROHIBITED_CONTENT: 'The prompt was refused as prohibited content.',
      BLOCKLIST: 'The prompt contains a blocked term.',
      SPII: 'The prompt was refused because it looks like it contains personal information.',
      NO_CANDIDATE: 'The model returned no result for this prompt.'
    }[reason] || ('The request was refused (' + reason + ').');
    return [base, msg, modelText].filter(Boolean).join(' ');
  }

  function apiMessage(status, data) {
    const e = data && data.error;
    return (e && e.message) ? e.message : 'HTTP ' + status;
  }

  const lengthOf = k => LYRIA.LENGTHS[k] || LYRIA.LENGTHS[LYRIA.DEFAULT_LENGTH];
  // Model IDs that answered 404 this session, so later calls skip straight to the fallback.
  const missing = new Set();
  const modelFor = k => lengthOf(k).ids.find(id => !missing.has(id)) || lengthOf(k).ids[0];

  /* Generate one clip. Retries transient errors with exponential backoff.
     opts: { key, prompt, seed, length: 'clip' | 'full', signal, onStatus(text) }
     Returns { bytes: Uint8Array, mime, text, seedSent, attempts, model }. */
  async function generate(opts) {
    if (!opts.key) throw new LyriaError('Add your Gemini API key first.');
    const L = lengthOf(opts.length);
    if (L.api === 'interactions') return generate4(opts);
    let withSeed = LYRIA.SEND_SEED, attempt = 0, model = modelFor(opts.length);
    const say = opts.onStatus || (() => {});
    for (;;) {
      attempt++;
      const ac = new AbortController(), timer = setTimeout(() => ac.abort(new Error('timeout')), LYRIA.TIMEOUT_MS);
      if (opts.signal) opts.signal.addEventListener('abort', () => ac.abort(opts.signal.reason), { once: true });
      let res, data, netErr = null;
      try {
        res = await fetch(LYRIA.API + 'models/' + encodeURIComponent(model) + ':generateContent', {
          method: 'POST', signal: ac.signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': opts.key },
          body: JSON.stringify(requestBody(opts.prompt, opts.seed, withSeed))
        });
        data = await res.json().catch(() => ({}));
      } catch (e) {
        if (opts.signal && opts.signal.aborted) throw new LyriaError('Cancelled.');
        netErr = e;
      } finally { clearTimeout(timer); }

      if (!netErr && res.ok) {
        const out = parseResponse(data);            // throws LyriaError({refused}) on a block
        return { bytes: b64ToBytes(out.audio.b64), mime: out.audio.mime, text: out.text, seedSent: withSeed, attempts: attempt, model };
      }

      // Model not found: try the next ID for this length, once each.
      if (!netErr && res.status === 404) {
        missing.add(model);
        const next = L.ids.find(id => !missing.has(id));
        if (next) { say(model + ' was not found; trying ' + next + '…'); model = next; attempt--; continue; }
      }

      // The seed field is not supported by every model: drop it once and retry immediately.
      if (!netErr && res.status === 400 && withSeed && /seed|generation_?config|unknown name/i.test(apiMessage(400, data))) {
        withSeed = false; say('This model rejected the seed setting; retrying without it…'); attempt--; continue;
      }
      if (!netErr && res.status === 400 && /safety|policy|prohibit|blocked/i.test(apiMessage(400, data)))
        throw new LyriaError(apiMessage(400, data), { refused: true, reason: 'POLICY' });

      // An empty prepay balance comes back as 402 or 429; retrying cannot help.
      if (!netErr && (res.status === 402 || res.status === 429) && /prepay|credits are depleted|billing/i.test(apiMessage(res.status, data)))
        throw new LyriaError('Your Gemini API prepay balance has run out. Top it up in Google AI Studio under Billing, then try again. (' + apiMessage(res.status, data) + ')', { status: res.status, billing: true });

      const transient = netErr || TRANSIENT.has(res.status);
      if (!transient || attempt > LYRIA.MAX_RETRIES) {
        if (netErr) throw new LyriaError('Network error: ' + (netErr.message || netErr) + '. If this keeps happening, check your connection or an ad blocker.');
        if (res.status === 401 || res.status === 403) throw new LyriaError('The API key was not accepted (' + res.status + '): ' + apiMessage(res.status, data));
        if (res.status === 404) throw new LyriaError('Model ' + L.ids.join(' / ') + ' was not found (404). The model ID may have changed; update LYRIA.LENGTHS in lyria.js. ' + apiMessage(404, data));
        throw new LyriaError(apiMessage(res.status, data) + (attempt > 1 ? ' (after ' + attempt + ' tries)' : ''), { status: res.status });
      }
      const ra = res && +res.headers.get('retry-after');
      const wait = ra ? ra * 1000 : LYRIA.BACKOFF_MS * 2 ** (attempt - 1) + Math.random() * 400;
      say('Temporary error (' + (netErr ? 'network' : res.status) + '). Retry ' + attempt + ' of ' + LYRIA.MAX_RETRIES + ' in ' + Math.round(wait / 1000) + ' s…');
      await sleep(wait);
    }
  }

  function b64ToBytes(b64) {
    const bin = atob(b64), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  const extFor = mime => /wav/i.test(mime) ? 'wav' : /ogg|opus/i.test(mime) ? 'ogg' : /flac/i.test(mime) ? 'flac' : /aac|mp4|m4a/i.test(mime) ? 'm4a' : 'mp3';

  /* ---------- Lyria 4 ---------- */
  // The whitelisted body for POST /interactions. previousId chains an edit (an isolated stem) to an earlier song.
  function requestBody4(prompt, previousId) {
    const body = { model: 'lyria-4', input: String(prompt || ''), background: true, response_format: { type: 'audio', mime_type: LYRIA.MIME4 } };
    if (previousId) body.previous_interaction_id = String(previousId);
    return body;
  }
  // Status, errors, text (song plan, lyrics) and the audio of an interaction.
  function parseInteraction(j) {
    const out = { status: typeof j.status === 'string' ? j.status : 'in_progress', error: '', code: '', text: [], audio: null };
    const errs = Array.isArray(j.errors) ? j.errors : j.error ? [j.error] : [];
    if (errs.length) { out.code = String(errs[0].code || ''); out.error = errs.map(e => [e.code, e.message].filter(Boolean).join(': ')).join('; ').slice(0, 500); }
    const blocks = [];
    (Array.isArray(j.steps) ? j.steps : []).forEach(st => { if (st && (st.type === 'model_output' || !st.type) && Array.isArray(st.content)) blocks.push(...st.content); });
    if (Array.isArray(j.outputs)) blocks.push(...j.outputs);
    for (const b of blocks) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.text.push(b.text.trim());
      if (b.type === 'audio' && typeof b.data === 'string' && b.data)
        out.audio = { b64: b.data, mime: !b.mime_type || /^audio\/(mp3|mpeg)$/i.test(b.mime_type) ? 'audio/mpeg' : b.mime_type };
    }
    return out;
  }
  /* Section names from a Lyria 4 song plan (the text that comes back with the audio), for the Edit chips. Loose on purpose:
     bracketed labels ([Verse 2], [Chorus - Full Band]) and lines that start with a section word, with or without
     numbers or times ("Verse 2 (0:40-1:10)", "0:00 Intro"). Returns up to 24 unique names in order of appearance. */
  const SECTION_RE = /^(?:(?:final|last|first|second|third|double|big)\s+)?(intro|verse|pre-?chorus|post-?chorus|chorus|bridge|outro|hook|drop|breakdown|interlude|solo|instrumental|refrain|build-?up|build)(?:\s*(\d{1,2}))?\b/i;
  function sectionNames(text) {
    const out = [], seen = new Set();
    const add = raw => {
      const t = String(raw).replace(/[*_#`]/g, ' ').replace(/\(?\d{1,2}:\d{2}\)?(\s*[-–—to]+\s*\(?\d{1,2}:\d{2}\)?)?/g, ' ')
        .replace(/\s+[-–—:].*$/, '').replace(/\s+/g, ' ').trim();
      const m = SECTION_RE.exec(t);
      if (!m) return;
      const name = t.slice(0, m[0].length).replace(/\s+/g, ' ').replace(/^./, c => c.toUpperCase()), k = name.toLowerCase();
      if (!seen.has(k) && out.length < 24) { seen.add(k); out.push(name); }
    };
    for (const line of String(text || '').split('\n')) {
      const br = line.match(/\[[^\]\n]{1,60}\]/g);
      if (br) { br.forEach(b => add(b.slice(1, -1))); continue; }
      add(line.replace(/^[\s>*#\-•\d.)]+(?=\D)/, m => /\d/.test(m) && !/^\s*\d+[.)]\s*$/.test(m) ? m : '').trim());
    }
    return out;
  }
  const BLOCK_CODES = new Set(['prohibited_content', 'recitation', 'safety', 'blocklist', 'content_blocked']);
  /* Generate one Lyria 4 song, or an edit of one (opts.previousId). The start request is sent once; polls retry.
     opts: { key, prompt, previousId, signal, onStatus(text) }. Returns { bytes, mime, text, id, seedSent: false, model }. */
  async function generate4(opts) {
    if (!opts.key) throw new LyriaError('Add your Gemini API key first.');
    const say = opts.onStatus || (() => {});
    const headers = { 'Content-Type': 'application/json', 'x-goog-api-key': opts.key };
    let res, data;
    try {
      res = await fetch(LYRIA.API + 'interactions', { method: 'POST', signal: opts.signal, headers, body: JSON.stringify(requestBody4(opts.prompt, opts.previousId)) });
      data = await res.json().catch(() => ({}));
    } catch (e) {
      if (opts.signal && opts.signal.aborted) throw new LyriaError('Cancelled.');
      // Not retried: if the request did reach Google, a second one would make (and bill) a second song.
      throw new LyriaError('Network error while starting the Lyria 4 song: ' + (e.message || e) + '. It was not retried, so check History in Google AI Studio before trying again.');
    }
    if (!res.ok) {
      const e = data && data.error, code = e && typeof e.code === 'string' ? e.code : '', msg = apiMessage(res.status, data);
      if (BLOCK_CODES.has(code) || /safety|policy|prohibit|blocked/i.test(msg)) throw new LyriaError(code === 'recitation' ? refusalText('RECITATION') : msg, { refused: true, reason: code || 'POLICY' });
      if ((res.status === 402 || res.status === 429) && /prepay|credits are depleted|billing/i.test(msg))
        throw new LyriaError('Your Gemini API prepay balance has run out. Top it up in Google AI Studio under Billing, then try again. (' + msg + ')', { status: res.status, billing: true });
      if (res.status === 401 || res.status === 403) throw new LyriaError('The API key was not accepted (' + res.status + '): ' + msg);
      throw new LyriaError(msg + (code ? ' (' + code + ')' : ''), { status: res.status });
    }
    const id = data && data.id;
    if (typeof id !== 'string' || !id) throw new LyriaError('Google did not return an interaction id.');
    const cancel = () => fetch(LYRIA.API + 'interactions/' + encodeURIComponent(id) + '/cancel', { method: 'POST', headers, body: '{}' }).catch(() => {});
    const t0 = Date.now();
    let errs = 0;
    for (;;) {
      if (opts.signal && opts.signal.aborted) { await cancel(); throw new LyriaError('Cancelled.'); }
      if (Date.now() - t0 > LYRIA.MAX_WAIT_MS) { await cancel(); throw new LyriaError('Lyria 4 did not finish within ' + Math.round(LYRIA.MAX_WAIT_MS / 60000) + ' minutes, so it was cancelled.'); }
      try { await sleepOrAbort(LYRIA.POLL_MS, opts.signal); } catch (_) { await cancel(); throw new LyriaError('Cancelled.'); }
      let j;
      try {
        const r = await fetch(LYRIA.API + 'interactions/' + encodeURIComponent(id), { headers: { 'x-goog-api-key': opts.key }, signal: opts.signal });
        j = await r.json().catch(() => null);
        if (!r.ok || !j) { if (TRANSIENT.has(r.status) && ++errs <= LYRIA.MAX_RETRIES) continue; throw new LyriaError(apiMessage(r.status, j) + ' (while checking the song)', { status: r.status }); }
      } catch (e) {
        if (e instanceof LyriaError) throw e;
        if (opts.signal && opts.signal.aborted) { await cancel(); throw new LyriaError('Cancelled.'); }
        if (++errs <= LYRIA.MAX_RETRIES) continue;
        throw new LyriaError('Network error while checking the Lyria 4 song: ' + (e.message || e) + '.');
      }
      errs = 0;
      const q = parseInteraction(j);
      if (q.status === 'in_progress') { say('Lyria 4 is making it… ' + Math.round((Date.now() - t0) / 1000) + ' s'); continue; }
      if (q.status === 'cancelled') throw new LyriaError('Cancelled.');
      if (q.status === 'failed' || !q.audio) {
        const blocked = BLOCK_CODES.has(q.code) || !q.audio && q.status === 'completed';
        throw new LyriaError(q.error || (q.status === 'completed' ? 'Lyria 4 finished without audio (a safety filter may have blocked it; blocked requests are not billed).' : 'Lyria 4 reported that the song failed.'), { refused: blocked, reason: q.code || (blocked ? 'NO_AUDIO' : '') });
      }
      return { bytes: b64ToBytes(q.audio.b64), mime: q.audio.mime, text: q.text.join('\n\n'), id, seedSent: false, attempts: 1, model: 'lyria-4' };
    }
  }
  function sleepOrAbort(ms, signal) {
    return new Promise((res, rej) => {
      const t = setTimeout(res, ms);
      if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')); }, { once: true });
    });
  }
  // Lyria 4 stems: isolate edits of the mix, in the wording of Google's prompt guide ("Isolate only the drum kit and percussion.").
  const ISOLATE = {
    drums: 'Isolate only the drum kit and percussion.',
    bass: 'Isolate only the bass.',
    chords: 'Isolate only the chords and pads (the harmony instruments), with no drums, no bass, no lead melody and no vocals.',
    melody: 'Isolate only the lead melody instruments, with no drums, no bass, no chords or pads and no vocals.',
    vocals: 'Isolate only the vocals.'
  };

  const api = { LYRIA, LyriaError, generate, generate4, requestBody, requestBody4, parseResponse, parseInteraction, sectionNames, ISOLATE, extFor, lengthOf, modelFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Lyria = api;
})(typeof self !== 'undefined' ? self : this);
