/* Songs like this mix: Gemini names real songs that already blend the chosen genres (seeds), then
   MusicAtlas's find_similar_tracks finds released songs near each seed. Results are merged and
   ranked so songs found from several blend seeds come first. Previews use Spotify's or YouTube's
   own embed players, created only on click; MusicAtlas audio is never played or linked.
   UMD like mix.js: the pure parts (prompt, parsers, merge, links) also run in Node. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Similar = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SIM = {
    // MusicAtlas sends no CORS headers, so browsers go through the GP Song Tools proxy (also used by
    // GP Blueprint; it accepts pages on gp-songtools.github.io). No key or sign-in.
    MCP_URL: 'https://suno-mcp-proxy.pcarenza.workers.dev/mcp',
    TOOL: 'find_similar_tracks',
    SEEDS: 5,                 // songs Gemini is asked for
    MAX_RESULTS: 30,          // rows shown after merging
    MCP_TIMEOUT_MS: 45000,
    GEMINI_API: 'https://generativelanguage.googleapis.com/v1beta/',
    GEMINI_FALLBACK: ['gemini-3.5-flash', 'gemini-3-flash'],
    BLUEPRINT_URL: '../gp-blueprint/'   // sibling GP Song Tools site; same address layout locally
  };

  class SimilarError extends Error {
    constructor(msg, extra) { super(msg); Object.assign(this, extra || {}); }
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ---------- Gemini: seed songs that blend the genres ----------

  /** The text sent to Gemini. `mix` = { genres: [names, primary first], mood, tempo, keyText, vocals }. */
  function seedPrompt(mix, n) {
    const g = mix.genres || [];
    const list = g.length > 1 ? g.slice(0, -1).join(', ') + ' and ' + g[g.length - 1] : (g[0] || '');
    return [
      g.length > 1
        ? `Name ${n || SIM.SEEDS} real, commercially released recordings whose sound already blends ${list} (${g[0]} leading).`
          + '\nEach song itself should mix these genres, not represent just one of them. If few songs blend all of them, pick songs that blend the leading genre with at least one of the others.'
        : `Name ${n || SIM.SEEDS} real, commercially released recordings that are clear examples of ${list}.`,
      `The mix is ${[mix.mood, mix.tempo ? Math.round(mix.tempo) + ' BPM' : '', mix.keyText, mix.vocals ? 'with vocals' : 'instrumental'].filter(Boolean).join(', ')}; prefer songs close to that.`,
      'Choose songs that are easy to find on Spotify, from different artists. Do not invent songs; if unsure a song exists, leave it out.',
      'Reply with one song per line in exactly this form and nothing else:',
      'Artist || Title'
    ].join('\n');
  }

  /** "Artist || Title" lines (also "Artist - Title" / "Artist – Title") → [{ artist, track }], de-duplicated. */
  function parseSeeds(text, max) {
    const out = [], seen = new Set();
    for (let line of String(text || '').split('\n')) {
      line = line.replace(/\*\*/g, '').replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim();
      if (!line) continue;
      let parts = line.split('||');
      if (parts.length < 2) parts = line.split(/\s+[–—-]\s+/);
      if (parts.length < 2) continue;
      const artist = parts[0].trim().replace(/^["“]|["”]$/g, '');
      const track = parts.slice(1).join(' - ').trim().replace(/^["“]|["”]$/g, '').replace(/\s*\(\d{4}\)\s*$/, '');
      if (!artist || !track || artist.length > 120 || track.length > 160) continue;
      const k = (artist + '|' + track).toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k); out.push({ artist, track });
      if (out.length >= (max || SIM.SEEDS)) break;
    }
    return out;
  }

  const SPECIALIZED = /lite|image|tts|live|audio|embedding|native|robotics|computer|learnlm/i;
  const UNSTABLE = /preview|exp|latest|\d{2}-\d{4}$/i;
  const version = id => parseFloat((id.match(/^gemini-(\d+(?:\.\d+)?)/) || [])[1] || '0');
  /** Newest general-purpose Flash text model, stable before preview (same rule as GP Blueprint). */
  function pickTextModel(ids) {
    const flash = (ids || []).filter(id => /^gemini-[\d.]+-flash/.test(id) && !SPECIALIZED.test(id));
    const byNewest = (a, b) => version(b) - version(a) || a.length - b.length;
    const ranked = flash.filter(id => !UNSTABLE.test(id)).sort(byNewest).concat(flash.filter(id => UNSTABLE.test(id)).sort(byNewest));
    return ranked[0] || '';
  }

  let modelCache = null;
  async function textModel(key, signal) {
    if (modelCache) return modelCache;
    try {
      const r = await fetch(SIM.GEMINI_API + 'models?pageSize=1000', { headers: { 'x-goog-api-key': key }, signal });
      if (r.ok) {
        const d = await r.json();
        const ids = (d.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
          .map(m => String(m.name || '').replace(/^models\//, ''));
        modelCache = pickTextModel(ids);
      } else if (r.status === 400 || r.status === 401 || r.status === 403) {
        throw new SimilarError('Google refused the API key (HTTP ' + r.status + '). Check it under Settings.');
      }
    } catch (e) { if (e instanceof SimilarError || (e && e.name === 'AbortError')) throw e; }
    return modelCache || SIM.GEMINI_FALLBACK[0];
  }

  /** Ask Gemini for blend seeds. Key only in the x-goog-api-key header. */
  async function askSeeds({ key, mix, signal }) {
    const model = await textModel(key, signal);
    const body = { contents: [{ role: 'user', parts: [{ text: seedPrompt(mix) }] }], generationConfig: { temperature: 0.6 } };
    let r;
    for (let i = 0; i < 2; i++) {
      r = await fetch(SIM.GEMINI_API + 'models/' + model + ':generateContent', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body), signal
      });
      if (r.status !== 503 && r.status !== 500) break;
      await sleep(1500);
    }
    if (!r.ok) {
      let msg = '';
      try { msg = ((await r.json()).error || {}).message || ''; } catch (_) {}
      throw new SimilarError(`Gemini couldn’t suggest seed songs (HTTP ${r.status})${msg ? ': ' + msg : '.'}`);
    }
    const d = await r.json();
    const parts = (((d.candidates || [])[0] || {}).content || {}).parts || [];
    const seeds = parseSeeds(parts.filter(p => !p.thought).map(p => p.text || '').join('\n'));
    if (!seeds.length) throw new SimilarError('Gemini didn’t name any songs for this mix. Try again, or change the genres.');
    return { model, seeds };
  }

  // ---------- MusicAtlas over MCP (Streamable HTTP), plain fetch ----------

  /** The JSON-RPC message with `id` from a JSON or text/event-stream body. */
  function readRpc(text, id) {
    const msgs = [];
    const t = String(text || '').trim();
    if (t.startsWith('{') || t.startsWith('[')) { try { const v = JSON.parse(t); (Array.isArray(v) ? v : [v]).forEach(m => msgs.push(m)); } catch (_) {} }
    else {
      for (const ev of t.split(/\r?\n\r?\n/)) {
        const data = ev.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
        if (data) { try { msgs.push(JSON.parse(data)); } catch (_) {} }
      }
    }
    return msgs.find(m => m && m.id === id) || null;
  }

  function mcpClient(url) {
    let session = '', proto = '2025-06-18', nextId = 1, toolName = '';
    async function post(payload, signal) {
      const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
      if (session) headers['mcp-session-id'] = session;
      if (nextId > 2) headers['mcp-protocol-version'] = proto;
      const ctl = new AbortController(), onAbort = () => ctl.abort();
      if (signal) signal.addEventListener('abort', onAbort);
      const timer = setTimeout(() => ctl.abort(), SIM.MCP_TIMEOUT_MS);
      try {
        const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), signal: ctl.signal });
        const sid = r.headers.get('mcp-session-id'); if (sid) session = sid;
        const text = await r.text();
        if (!r.ok) throw new SimilarError(`MusicAtlas answered HTTP ${r.status}.`, { transient: r.status >= 500 || r.status === 429 });
        return text;
      } catch (e) {
        if (signal && signal.aborted) throw e;
        if (e instanceof SimilarError) throw e;
        throw new SimilarError(ctl.signal.aborted ? 'MusicAtlas took too long to answer.' : 'Couldn’t reach MusicAtlas (network or proxy problem).', { transient: true });
      } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); }
    }
    async function rpc(method, params, signal) {
      const id = nextId++;
      const msg = readRpc(await post({ jsonrpc: '2.0', id, method, params }, signal), id);
      if (!msg) throw new SimilarError('MusicAtlas sent a reply this page couldn’t read.', { transient: true });
      if (msg.error) throw new SimilarError('MusicAtlas: ' + (msg.error.message || 'error'), { transient: /5\d\d|timeout|rate/i.test(msg.error.message || '') });
      return msg.result;
    }
    async function connect(signal) {
      const init = await rpc('initialize', { protocolVersion: proto, capabilities: {}, clientInfo: { name: 'gp-randomash', version: '1.0.0' } }, signal);
      if (init && init.protocolVersion) proto = init.protocolVersion;
      await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, signal);
      const list = await rpc('tools/list', {}, signal);
      const tools = (list && list.tools) || [];
      const t = tools.find(x => x.name === SIM.TOOL) || tools.find(x => x.name.endsWith(SIM.TOOL));
      if (!t) throw new SimilarError('MusicAtlas no longer offers similar-track search.');
      toolName = t.name;
    }
    async function similar(artist, track, signal) {
      if (!toolName) await connect(signal);
      const res = await rpc('tools/call', { name: toolName, arguments: { artist, track } }, signal);
      const text = ((res && res.content) || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
      if (res && res.isError) throw new SimilarError(text || 'MusicAtlas couldn’t search for this song.');
      return res && res.structuredContent && res.structuredContent.matches ? res.structuredContent : (parseSimilar(text) || { text });
    }
    return { similar };
  }

  /** MusicAtlas's reply is JSON, sometimes followed by a sentence; take the outermost object. */
  function parseSimilar(text) {
    const t = String(text || ''), a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(t.slice(a, b + 1)); } catch (_) { return null; }
  }

  /** Search from every seed, one call at a time (MusicAtlas fails parallel calls); one retry on transient errors. */
  async function searchAll({ seeds, url, signal, onProgress }) {
    const client = mcpClient(url || SIM.MCP_URL);
    const results = [];
    for (let i = 0; i < seeds.length; i++) {
      const s = seeds[i];
      if (onProgress) onProgress(i, seeds.length, s);
      let r = null, error = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        try { r = await client.similar(s.artist, s.track, signal); error = ''; break; }
        catch (e) {
          if (signal && signal.aborted) throw e;
          error = e.message || String(e);
          if (!e.transient || attempt) break;
          await sleep(1500);
        }
      }
      const matches = (r && Array.isArray(r.matches)) ? r.matches : [];
      const pending = !error && !matches.length;
      results.push({ seed: s, source: r && r.source_track, matches, hashtags: (r && r.hashtags) || [], error,
        note: pending ? 'MusicAtlas has no matches yet; it may be analyzing this song. Try again in about a minute.' : '' });
    }
    return results;
  }

  // ---------- merge, rank, links ----------

  const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const keyOf = m => (m.platform_ids && m.platform_ids.spotify) ? 'sp:' + m.platform_ids.spotify : 'at:' + norm(m.artist) + '|' + norm(m.title);

  /** Merge per-seed results: songs found from more seeds first, then by their best position. Seeds themselves are left out. */
  function merge(results, max) {
    const seedKeys = new Set();
    results.forEach(r => {
      seedKeys.add('at:' + norm(r.seed.artist) + '|' + norm(r.seed.track));
      if (r.source) seedKeys.add(keyOf(r.source)).add('at:' + norm(r.source.artist) + '|' + norm(r.source.title));
    });
    const byKey = new Map();
    results.forEach((r, si) => r.matches.forEach((m, pos) => {
      const k = keyOf(m), ka = 'at:' + norm(m.artist) + '|' + norm(m.title);
      if (seedKeys.has(k) || seedKeys.has(ka)) return;
      const cur = byKey.get(k) || byKey.get(ka);
      if (cur) { if (!cur.seeds.includes(si)) cur.seeds.push(si); cur.best = Math.min(cur.best, pos); return; }
      const e = { match: m, seeds: [si], best: pos };
      byKey.set(k, e); byKey.set(ka, e);
    }));
    const list = [...new Set(byKey.values())];
    list.sort((a, b) => b.seeds.length - a.seeds.length || a.best - b.best || a.seeds[0] - b.seeds[0]);
    return list.slice(0, max || SIM.MAX_RESULTS);
  }

  const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
  /** Embed and link-out addresses for a match: Spotify first, then YouTube, else a Spotify search link. */
  function links(m) {
    const p = (m && m.platform_ids) || {};
    const sp = ID_RE.test(p.spotify || '') ? p.spotify : '', yt = ID_RE.test(p.youtube || '') ? p.youtube : '';
    const out = { embed: null, open: [] };
    if (sp) { out.embed = { kind: 'spotify', src: 'https://open.spotify.com/embed/track/' + sp }; out.open.push({ label: 'Spotify', href: 'https://open.spotify.com/track/' + sp }); }
    if (yt) { if (!out.embed) out.embed = { kind: 'youtube', src: 'https://www.youtube.com/embed/' + yt }; out.open.push({ label: 'YouTube', href: 'https://www.youtube.com/watch?v=' + yt }); }
    // GP Blueprint analyses this recording (MusicAtlas, and Gemini listens to the YouTube link) and writes a Suno/Mozart kit.
    const q = new URLSearchParams({ artist: (m && m.artist) || '', song: (m && m.title) || '' });
    if (yt) q.set('youtube', 'https://www.youtube.com/watch?v=' + yt);
    q.set('from', 'randomash');
    out.blueprint = SIM.BLUEPRINT_URL + '?' + q.toString();
    if (!out.open.length) out.open.push({ label: 'Search Spotify', href: 'https://open.spotify.com/search/' + encodeURIComponent(((m && m.artist) || '') + ' ' + ((m && m.title) || '')) });
    return out;
  }

  return { SIM, SimilarError, seedPrompt, parseSeeds, pickTextModel, askSeeds, readRpc, parseSimilar, mcpClient, searchAll, merge, links };
});
