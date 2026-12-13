/* ACE-Step 1.5 client: the owner's own pod (RunPod), called straight from the browser.
   The pod key is sent only as an "Authorization: Bearer" header, and only to addresses that pass
   podOrigin() (RunPod proxy hosts, or localhost). It is never put in a URL, a log or an error message. */
(function (root) {
  'use strict';

  // ---- config: the one place for these ----
  const ACE = {
    DURATION: { min: 10, max: 600, step: 5, def: 30 },   // seconds
    LM_MODEL: 'acestep-5Hz-lm-4B',
    POLL_MS: 3000,
    MAX_WAIT_MS: 20 * 60 * 1000,
    REQ_TIMEOUT_MS: 30000,
    MAX_RETRIES: 3,                                      // network and 5xx only, never for release_task; backoff 1.5 s * 2^n
    BACKOFF_MS: 1500,
    FILE_RE: /^\/v1\/audio\?path=[^\s]+$/,
    /* LoRAs the pod's start script loads (one config object each, so a picker can come later).
       `adapter` is the name the pod loaded it under; `trigger` is added to the start of the prompt that is
       SENT (never the text the user typed) while the LoRA is on, and taken out while it is off. */
    // `path` is the LoRA's folder ON THE POD, used by the Load LoRA button (POST /v1/lora/load).
    LORAS: [{ id: 'alt_rock', name: 'Alt rock', adapter: 'alt_rock', trigger: 'roti-4ltrntv', path: '/workspace/loras/alt-rock' }],
    // The models spec_to_suno ("Spec to AI Music") offers; shown in the menu even before Check pod.
    KNOWN_MODELS: ['acestep-v15-xl-sft', 'acestep-v15-xl-turbo', 'acestep-v15-xl-base', 'acestep-v15-sft', 'acestep-v15-turbo', 'acestep-v15-base'],
    CORS_SNIPPET: 'sed -i \'s#allow_origins=\\["null", "http://localhost", "http://127.0.0.1"\\]#allow_origins=["null", "http://localhost", "http://127.0.0.1", "https://gp-songtools.github.io"]#\' acestep/api/route_setup.py'
  };

  class AceError extends Error {
    constructor(message, extra) { super(message); this.name = 'AceError'; this.refused = false; Object.assign(this, extra || {}); }
  }

  const sleep = (ms, signal) => new Promise((res, rej) => {
    if (signal && signal.aborted) return rej(new AceError('Cancelled.', { code: 'cancelled' }));
    const t = setTimeout(res, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(new AceError('Cancelled.', { code: 'cancelled' })); }, { once: true });
  });

  /* The origin to talk to, or null. Only https RunPod proxy hosts, or localhost / 127.0.0.1 over http or https. */
  function podOrigin(url) {
    let u;
    try { u = new URL(String(url || '').trim()); } catch (_) { return null; }
    if (u.username || u.password) return null;
    const h = u.hostname.toLowerCase();
    if (u.protocol === 'https:' && h.endsWith('.proxy.runpod.net') && h.length > '.proxy.runpod.net'.length) return u.origin;
    if ((u.protocol === 'http:' || u.protocol === 'https:') && (h === 'localhost' || h === '127.0.0.1')) return u.origin;
    return null;
  }

  const stepsFor = model => /turbo/i.test(String(model || '')) ? 8 : 50;
  const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+v)));

  /* The whitelisted body for POST /release_task. Nothing else is ever sent. */
  function requestBody(o) {
    const D = ACE.DURATION;
    const body = {
      prompt: String(o.prompt || ''),
      lyrics: '[Instrumental]',
      task_type: 'text2music',
      audio_duration: clampInt(Number.isFinite(+o.duration) ? o.duration : D.def, D.min, D.max),
      use_random_seed: false,
      seed: clampInt(Number.isFinite(+o.seed) ? o.seed : 0, 0, 2147483647),
      bpm: clampInt(Number.isFinite(+o.bpm) ? o.bpm : 120, 30, 300)
    };
    if (o.keyScale) body.key_scale = String(o.keyScale);
    body.time_signature = '4';
    body.vocal_language = 'en';
    body.inference_steps = Number.isInteger(+o.steps) && +o.steps > 0 ? clampInt(o.steps, 1, 200) : stepsFor(o.model);
    if (o.model) body.model = String(o.model);
    body.batch_size = 1;
    body.thinking = true;
    body.use_cot_caption = false;
    body.lm_model_path = o.lm || ACE.LM_MODEL;
    body.audio_format = 'mp3';
    return body;
  }

  const onLocalPage = () => typeof location === 'undefined' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname || '');
  const OFFLINE = 'The ACE-Step pod is not answering. Start the pod on RunPod (and its API server), or check the pod address.';
  const KEYMSG = 'The pod refused the key. Check the pod API key in Settings against the one on the pod.';
  const CORSMSG = 'The pod is blocking this site (a browser CORS rule), or it is not running. Allow this site on the pod: open API keys & settings, ACE-Step pod, “Allow this website on the pod”. It always works when Randomash runs on localhost.';

  /* One request to the pod. Returns { res, text } for a raw read; callers unwrap. Retries network
     errors and 5xx. Throws AceError with code no_url | key | offline | cors | tool_error | cancelled. */
  async function request(base, key, path, opts) {
    opts = opts || {};
    const origin = podOrigin(base);
    if (!origin) throw new AceError('Set your pod address first (https://<pod-id>-8000.proxy.runpod.net).', { code: 'no_url' });
    if (!key) throw new AceError('Add your pod API key first.', { code: 'key' });
    const headers = { Authorization: 'Bearer ' + key };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    for (let attempt = 0; ; attempt++) {
      const ac = new AbortController(), timeout = opts.timeout || ACE.REQ_TIMEOUT_MS;
      const timer = setTimeout(() => ac.abort(new Error('timeout')), timeout);
      const onAbort = () => ac.abort(opts.signal.reason);
      if (opts.signal) { if (opts.signal.aborted) { clearTimeout(timer); throw new AceError('Cancelled.', { code: 'cancelled' }); } opts.signal.addEventListener('abort', onAbort, { once: true }); }
      let res = null, err = null;
      try {
        res = await fetch(origin + path, {
          method: opts.method || 'GET', headers, signal: ac.signal, redirect: 'error',
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
        });
        if (opts.raw && res.ok) { const buf = new Uint8Array(await res.arrayBuffer()); return { res, bytes: buf }; }
        return { res, text: await res.text() };
      } catch (e) { err = e; }
      finally { clearTimeout(timer); if (opts.signal) opts.signal.removeEventListener('abort', onAbort); }
      if (opts.signal && opts.signal.aborted) throw new AceError('Cancelled.', { code: 'cancelled' });
      // A TypeError from a page that is not on localhost is typically the pod's CORS rule: retrying cannot help.
      if (err instanceof TypeError && !onLocalPage()) throw new AceError(CORSMSG, { code: 'cors' });
      // noRetry: a POST that starts a job. If the request reached the pod, a retry would queue a second job.
      if (opts.noRetry || attempt >= ACE.MAX_RETRIES) throw new AceError(OFFLINE, { code: 'offline' });
      await sleep(ACE.BACKOFF_MS * 2 ** attempt, opts.signal);
    }
  }

  /* One JSON call, with 5xx retries. Returns the unwrapped `data` of the pod's {data, code, error} reply. */
  async function pod(base, key, path, opts) {
    opts = opts || {};
    for (let attempt = 0; ; attempt++) {
      const { res, text } = await request(base, key, path, opts);
      if (res.status === 401 || res.status === 403) throw new AceError(KEYMSG, { code: 'key' });
      if (res.status >= 500 && !opts.noRetry && attempt < ACE.MAX_RETRIES) { await sleep(ACE.BACKOFF_MS * 2 ** attempt, opts.signal); continue; }
      let j;
      try { j = JSON.parse(text); } catch (_) { throw new AceError(OFFLINE, { code: 'offline' }); }   // a stopped pod answers with HTML
      if (j && typeof j === 'object' && !Array.isArray(j) && 'code' in j) {
        if (Number(j.code) !== 200 || j.error) {
          if (Number(j.code) === 401 || Number(j.code) === 403) throw new AceError(KEYMSG, { code: 'key' });
          throw new AceError(String(j.error || 'The pod answered with code ' + j.code + '.').slice(0, 500), { code: 'tool_error' });
        }
        return j.data;
      }
      // FastAPI errors that aren't wrapped ({ "detail": "Model not initialized" }): keep the pod's own reason.
      const detail = j && typeof j === 'object' && !Array.isArray(j) ? (typeof j.detail === 'string' ? j.detail : j.detail ? JSON.stringify(j.detail) : '') : '';
      const said = detail ? ': ' + String(detail).slice(0, 300).trim() : '';
      if (!res.ok) throw new AceError('The pod answered HTTP ' + res.status + said + (/[.!?]$/.test(said) ? '' : '.'), { code: 'tool_error', status: res.status, detail });
      return j;
    }
  }

  /* Model names, read loosely. Handles ACE-Step's /v1/model_inventory ({models: [{name}], default_model}),
     the OpenRouter-format /v1/models that ACE-Step actually serves at that address
     ({data: [{id: "acestep/<name>", name: "ACE-Step <name>"}]}), a bare list, or an object keyed by name. */
  function modelNames(m) {
    const list = Array.isArray(m) ? m : m && (m.models || m.available_models || m.loaded_models || (Array.isArray(m.data) ? m.data : null));
    const arr = Array.isArray(list) ? list : list && typeof list === 'object' ? Object.keys(list) : [];
    const strip = n => n.replace(/^acestep\//, '');   // OpenRouter ids carry an "acestep/" prefix
    const names = arr.map(x => (x && typeof x === 'object' ? (x.id ? strip(String(x.id)) : x.name || x.model || x.model_name || x.config_path) : x))
      .filter(n => typeof n === 'string' && n);
    const def = m && !Array.isArray(m) && typeof m.default_model === 'string' ? m.default_model : null;
    if (def && !names.includes(def)) names.unshift(def);
    return [...new Set(names)];
  }

  /* Online check plus the pod's models. ACE-Step serves an OpenRouter-format list at /v1/models (its own router
     is registered first and wins), so ask /v1/model_inventory, which also lists models on disk that are not
     loaded; fall back to /v1/models on pods without it. Returns { online, models (loaded), available
     (on the pod's disk but not loaded), defaultModel }. */
  async function status(base, key) {
    await pod(base, key, '/health', { timeout: 15000 });
    let inv = null;
    try { inv = await pod(base, key, '/v1/model_inventory', { timeout: 15000 }); }
    catch (e) { if (e.code !== 'tool_error') throw e; }   // e.g. 404 on an older pod: fall back
    if (inv && Array.isArray(inv.models)) {
      const named = inv.models.filter(x => x && typeof x.name === 'string' && x.name);
      const loaded = named.filter(x => x.is_loaded).map(x => x.name);
      const available = named.filter(x => !x.is_loaded).map(x => x.name);
      const def = typeof inv.default_model === 'string' ? inv.default_model : '';
      return { online: true, models: loaded.length ? loaded : (def ? [def] : []), available, defaultModel: def };
    }
    const m = await pod(base, key, '/v1/models', { timeout: 15000 });
    const names = modelNames(m);
    return { online: true, models: names, available: [], defaultModel: (m && !Array.isArray(m) && typeof m.default_model === 'string' && m.default_model) || names[0] || '' };
  }

  // ---- LoRA (style add-on). The switch is server-wide, not per song: see generate() for the order. ----
  const loraById = id => ACE.LORAS.find(l => l.id === id) || ACE.LORAS[0];
  const reEsc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Adapter names from /v1/lora/status `adapters`, read loosely: a list of names or objects, or an object keyed by name.
  function adapterNames(a) {
    const arr = Array.isArray(a) ? a : a && typeof a === 'object' ? Object.keys(a) : [];
    return arr.map(x => typeof x === 'string' ? x : x && (x.name || x.adapter_name || x.id)).filter(n => typeof n === 'string' && n);
  }
  /* GET /v1/lora/status -> { loaded, on, scale, adapters, scales }. `loaded` false means the pod was started
     without the LoRA. */
  async function loraStatus(base, key, signal) {
    // noRetry: a 500 here is usually "Model not initialized" (a definite answer, not a glitch), and the state is
    // read again after every run, so backing off and retrying would only delay the song.
    const d = await pod(base, key, '/v1/lora/status', { timeout: 15000, signal, noRetry: true }) || {};
    return { loaded: !!d.lora_loaded, on: !!d.use_lora, scale: Number.isFinite(+d.lora_scale) ? +d.lora_scale : 1,
      adapters: adapterNames(d.adapters), scales: d.scales && typeof d.scales === 'object' ? d.scales : {} };
  }
  /* Set the server's LoRA to match the switch: strength first (only when on), then the toggle.
     Throws AceError code 'lora' on any failure, so the caller never sends a song in the wrong style. */
  async function loraApply(base, key, o) {
    const on = !!o.on, fail = e => new AceError('The LoRA switch failed, so the song was not sent: ' + (e && e.message || e), { code: 'lora' });
    try {
      if (on) await pod(base, key, '/v1/lora/scale', { method: 'POST', signal: o.signal,
        body: { scale: Math.max(0, Math.min(1, Number.isFinite(+o.scale) ? +o.scale : 1)), adapter_name: o.adapter } });
      const d = await pod(base, key, '/v1/lora/toggle', { method: 'POST', body: { use_lora: on }, signal: o.signal });
      if (d && typeof d.use_lora === 'boolean' && d.use_lora !== on) throw new Error('the pod reports the LoRA is still ' + (d.use_lora ? 'on' : 'off') + '.');
    } catch (e) { if (e && e.code === 'cancelled') throw e; throw fail(e); }
  }
  /* Load a LoRA onto the pod (POST /v1/lora/load), normally the pod's start script's job. Never retried: a
     second attempt after a lost reply would fail with "Adapter name already in use". Loading reads the weights
     onto the GPU, so allow a few minutes. Errors keep the pod's own reason (see loraLoadHint for plain words). */
  async function loraLoad(base, key, lora, signal) {
    return pod(base, key, '/v1/lora/load', { method: 'POST', body: { lora_path: lora.path, adapter_name: lora.adapter },
      timeout: 5 * 60 * 1000, signal, noRetry: true });
  }
  // A plain-words explanation for the load errors seen on real pods, or ''.
  function loraLoadHint(msg, lora) {
    const m = String(msg || '');
    if (/Repo id must be|HFValidationError|adapter_model/i.test(m))
      return 'The folder has adapter_config.json but no weights file named adapter_model.safetensors, so the loader tried to download it instead. On the pod, run: cd ' + lora.path + ' && cp <your .safetensors file> adapter_model.safetensors, then press Load LoRA again.';
    if (/already in use/i.test(m)) return 'It is already loaded under that name. Press Check pod to refresh the switch.';
    if (/path not found/i.test(m)) return 'There is no folder at ' + lora.path + ' on the pod. Put the LoRA there (adapter_config.json plus adapter_model.safetensors).';
    if (/Invalid adapter/i.test(m)) return 'The folder ' + lora.path + ' has no adapter_config.json.';
    if (/not initiali[sz]ed/i.test(m)) return 'The pod hasn’t loaded its model yet. Generate one song with the LoRA switch off first, then press Load LoRA.';
    return '';
  }

  /* The prompt to SEND: every occurrence of the trigger word is taken out (whole word, any case); when on, it is
     then put once at the very start. So it is never doubled, and an "on" prompt always starts with it. */
  function withTrigger(prompt, trigger, on) {
    const p = String(prompt || '').trim();
    if (!trigger) return p;
    const rest = p.replace(new RegExp('(^|[\\s,])' + reEsc(trigger) + '(?=$|[\\s,.])', 'gi'), '$1')
      .replace(/(\s*,\s*){2,}/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '').replace(/[ \t]{2,}/g, ' ').trim();
    return on ? (rest ? trigger + ', ' + rest : trigger) : rest;
  }

  const clock = ms => { const s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  /* Generate one track. opts: { base, key, body, signal, onStatus(text), lora }.
     `lora` ({ on, scale, adapter }) sets the server's LoRA right before this song is submitted; the caller runs
     songs one at a time, so no other toggle is sent until this one has finished. Omit it to leave the LoRA alone.
     Returns { bytes, mime, text, seedSent, model, seed, attempts }. */
  async function generate(opts) {
    const say = opts.onStatus || (() => {});
    const t0 = Date.now(), sig = opts.signal;
    if (opts.lora) { say('Setting the LoRA ' + (opts.lora.on ? 'on' : 'off') + ' on the pod…'); await loraApply(opts.base, opts.key, Object.assign({ signal: sig }, opts.lora)); }
    say('Sending the request to the pod…');
    // Sent once, never retried: a retry after a lost reply would queue a duplicate job on the pod.
    const task = await pod(opts.base, opts.key, '/release_task', { method: 'POST', body: opts.body, signal: sig, noRetry: true });
    const id = task && task.task_id;
    if (!id || typeof id !== 'string') throw new AceError('The pod did not return a task id.', { code: 'tool_error' });
    let polls = 0;
    for (;;) {
      if (Date.now() - t0 > ACE.MAX_WAIT_MS) throw new AceError('The pod did not finish within ' + Math.round(ACE.MAX_WAIT_MS / 60000) + ' minutes. Check the pod on RunPod.', { code: 'timeout' });
      const d = await pod(opts.base, opts.key, '/query_result', { method: 'POST', body: { task_id_list: [id] }, signal: sig });
      const list = Array.isArray(d) ? d : [];
      const item = list.find(x => x && x.task_id === id) || list[0];
      if (!item) throw new AceError('The pod does not know this task. It may have restarted.', { code: 'tool_error' });
      let parsed = item.result;
      if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch (_) { parsed = []; } }
      if (!Array.isArray(parsed)) parsed = [];
      const st = Number(item.status);
      if (st === 1) {
        const f = parsed.find(x => x && typeof x.file === 'string' && ACE.FILE_RE.test(x.file));
        if (!f) throw new AceError('The pod finished but returned no audio file.', { code: 'tool_error' });
        say('Downloading the track from the pod…');
        const r = await request(opts.base, opts.key, f.file, { raw: true, timeout: 120000, signal: sig });
        if (r.res.status === 401 || r.res.status === 403) throw new AceError(KEYMSG, { code: 'key' });
        if (!r.res.ok || !r.bytes || !r.bytes.length) throw new AceError('The pod could not send the audio file (HTTP ' + r.res.status + ').', { code: 'tool_error' });
        const ct = (r.res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        return { bytes: r.bytes, mime: /^audio\//.test(ct) ? ct : 'audio/mpeg', text: '', seedSent: true,
          model: opts.body.model || 'pod default', seed: f.seed_value != null ? f.seed_value : opts.body.seed, attempts: 1 };
      }
      if (st === 2) {
        const first = parsed[0] || {};
        throw new AceError(String(item.error || first.error || first.generation_info || 'The pod reported that the job failed.').slice(0, 500), { code: 'tool_error' });
      }
      say(polls++ === 0 ? 'Queued on the pod…' : 'Generating on the pod… ' + clock(Date.now() - t0));
      await sleep(ACE.POLL_MS, sig);
    }
  }

  const api = { ACE, AceError, podOrigin, stepsFor, requestBody, pod, status, generate, modelNames, clock,
    loraById, loraStatus, loraApply, loraLoad, loraLoadHint, withTrigger, adapterNames };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Ace = api;
})(typeof self !== 'undefined' ? self : this);
