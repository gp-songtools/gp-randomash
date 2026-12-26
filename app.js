/* Randomash UI. Depends on mix.js (Mix), lyria.js (Lyria), ace.js (Ace), flash.js (Flash), store.js (Store). */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const UIKEY = 'randomash.ui.v1', KEYKEY = 'randomash.key.v1', BALKEY = 'randomash.balance.v1';
  const ACEKEY = 'randomash.acekey.v1', ACECFG = 'randomash.ace.v1';
  const FLASHKEY = 'randomash.flashkey.v1', FLASHCFG = 'randomash.flash.v1';
  const lsGet = k => { try { return localStorage.getItem(k); } catch (_) { return null; } };
  const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (_) {} };
  const qs = new URLSearchParams(location.search);

  // ---------- state ----------
  const EXAMPLE_GENRES = ['deep-house', 'neo-soul'];
  let IDX = null;
  const S = {
    genres: [], tempo: 120, energy: 50, mood: 'cinematic', key: 'minor', root: '', mode: '', arrangement: 'none',
    seed: randSeed(), seedRandom: true, vocals: false, stems: false, split: false, dry: true, length: Lyria.LYRIA.DEFAULT_LENGTH,
    engine: 'lyria', aceSeconds: Ace.ACE.DURATION.def, bands: '',
    flashSeconds: Flash.FLASH.DURATION.def, flashLyrics: '',     // Flash: duration and the words it sings (empty = instrumental)
    loraOn: false, loraScale: 1, loraId: Ace.ACE.LORAS[0].id,   // ACE-Step LoRA switch; the pod's real state wins on load
    autoMatch: true,                                            // play a saved clip when the mix matches a past run
    promptEdited: false, prompt: ''
  };
  /* What the pod says about the LoRA, read from /v1/lora/status (never saved):
     nocreds | checking | ready | notloaded | unreachable. Only 'ready' enables the switch. */
  let loraSrv = { state: 'nocreds', msg: '' }, loraSeq = 0;
  let tempoTouched = false, busy = false, abortCtl = null, currentRunId = null, apiKey = '';
  // ACE-Step pod: address, model and steps are saved in randomash.ace.v1; the key only when Remember is ticked.
  let aceKeyVal = '', aceCfg = { url: '', model: '', steps: 0 }, aceDefaultModel = '';
  // Flash pod (ACE Music v1 Flash behind the owner's proxy): address saved in randomash.flash.v1; the key only when Remember is ticked.
  let flashKeyVal = '', flashCfg = { url: '' };

  function randSeed() { return Math.floor(Math.random() * 2147483647); }
  const LEN = () => Lyria.lengthOf(S.length);
  // Lyria 4 (Interactions API): stems are "isolate" edits of the mix, so they line up with it.
  const isL4 = () => !isAce() && !isFlash() && LEN().api === 'interactions';
  const unitCost = () => LEN().costUsd;
  // State as the prompt template sees it: adds the length wording for the chosen option.
  const isAce = () => S.engine === 'ace';
  const isFlash = () => S.engine === 'flash';
  const engineName = e => e === 'ace' ? 'ACE-Step' : e === 'flash' ? 'Flash' : 'Lyria';
  // Vocals: not for ACE-Step (S.vocals is kept so switching back restores the tick). Flash sings only what is written
  // in the lyrics box, so a ticked Vocals with no lyrics is an instrumental.
  const flashWords = () => S.flashLyrics.trim();
  const vocalsOn = () => S.vocals && !isAce() && (!isFlash() || !!flashWords());
  // Flash has no length wording in its description (the duration is its own field); null leaves the clause out.
  const ps = () => Object.assign({}, S, { lengthText: isFlash() ? null : LEN().promptLength, vocals: vocalsOn() });
  const clock = sec => Ace.clock(sec * 1000);
  // The vocal style the primary genre brings (genre's own, else its family's).
  const primaryVocals = () => Mix.vocalStyle(IDX && IDX.byId[S.genres[0]]);

  // ---------- boot ----------
  async function boot() {
    $('modelInfo').innerHTML = Object.values(Lyria.LYRIA.LENGTHS).map(L =>
      `${esc(L.label)}: <code>${esc(L.ids[0])}</code>${L.ids.length > 1 ? ` (falls back to <code>${esc(L.ids.slice(1).join(', '))}</code>)` : ''}, about $${L.costUsd.toFixed(2)} each`).join('<br>')
      + '<br>ACE-Step: the model on your own pod (Pod default, or pick one under ACE-Step pod), any length from 10 s to 10 min, no per-clip charge'
      + `<br>Flash: <code>${esc(Flash.FLASH.NAME)}</code> on your own pod behind the Flash proxy, any length from 10 s to 10 min, sings your lyrics, no per-clip charge`;
    $('aceCorsCmd').textContent = Ace.ACE.CORS_SNIPPET;
    let cat;
    try { cat = await (await fetch('genres.json', { cache: 'no-cache' })).json(); }
    catch (e) { setStatus('Could not load genres.json. Serve this folder over http(s); opening the file directly does not work.', 'err'); return; }
    IDX = Mix.index(cat);
    buildControls(); buildPicker(); loadUI(); loadKey(); loadAce(); loadFlash(); wire();
    if (qs.get('dry') === '1') S.dry = true;
    heard.key = genreKey(S.genres);                                   // no "Heard before" clip on page load
    applyStateToControls(); applyLoraControls(); renderAll();
    renderBalance();
    if (isAce()) { refreshLora(); learnDefaultModel(); }              // read the pod's LoRA state and default model on open
    await initFolder(); await renderHistory();
  }

  function loadUI() {
    try {
      const u = JSON.parse(lsGet(UIKEY) || 'null');
      if (!u) return;
      if (Array.isArray(u.genres)) S.genres = u.genres.filter(id => IDX.byId[id]);
      for (const k of ['tempo', 'energy', 'seed']) if (Number.isFinite(u[k])) S[k] = u[k];
      if (Mix.MOODS.includes(u.mood)) S.mood = u.mood;
      if (Mix.KEY_FEELS[u.key]) S.key = u.key;
      if (Mix.KEY_ROOTS.some(r => r.id === u.root)) S.root = u.root;
      if (Mix.MODES.some(m => m.id === u.mode)) S.mode = u.mode;
      if (u.arrangement in Mix.ARRANGEMENTS) S.arrangement = u.arrangement;
      if (Lyria.LYRIA.LENGTHS[u.length]) S.length = u.length;
      if (u.engine === 'ace' || u.engine === 'lyria' || u.engine === 'flash') S.engine = u.engine;
      if (Number.isFinite(u.aceSeconds)) S.aceSeconds = aceSecs(u.aceSeconds);
      if (Number.isFinite(u.flashSeconds)) S.flashSeconds = flashSecs(u.flashSeconds);
      if (typeof u.bands === 'string') S.bands = u.bands.slice(0, 200);
      if (typeof u.flashLyrics === 'string') S.flashLyrics = u.flashLyrics.slice(0, Flash.FLASH.TEXT_MAX);
      for (const k of ['seedRandom', 'vocals', 'stems', 'split', 'dry', 'promptEdited', 'loraOn', 'autoMatch']) if (typeof u[k] === 'boolean') S[k] = u[k];
      if (Number.isFinite(u.loraScale) && u.loraScale >= 0 && u.loraScale <= 1) S.loraScale = u.loraScale;
      if (Ace.ACE.LORAS.some(l => l.id === u.loraId)) S.loraId = u.loraId;
      if (typeof u.prompt === 'string') S.prompt = u.prompt;
      tempoTouched = !!u.tempoTouched;
    } catch (_) {}
  }
  function saveUI() {
    lsSet(UIKEY, JSON.stringify(Object.assign({}, S, { tempoTouched })));
  }

  function loadKey() {
    const k = lsGet(KEYKEY);
    if (k) { apiKey = k; $('key').value = k; $('keyRemember').checked = true; }
  }
  const aceSecs = v => { const D = Ace.ACE.DURATION; return Math.max(D.min, Math.min(D.max, Math.round(v / D.step) * D.step)); };
  const flashSecs = v => { const D = Flash.FLASH.DURATION; return Math.max(D.min, Math.min(D.max, Math.round(v / D.step) * D.step)); };
  function loadFlash() {
    try {
      const c = JSON.parse(lsGet(FLASHCFG) || 'null');
      if (c && typeof c === 'object' && typeof c.url === 'string' && Flash.origin(c.url)) flashCfg.url = Flash.origin(c.url);
    } catch (_) {}
    const k = lsGet(FLASHKEY);
    if (k) { flashKeyVal = k; $('flashKey').value = k; $('flashRemember').checked = true; }
    $('flashUrl').value = flashCfg.url;
  }
  const saveFlash = () => lsSet(FLASHCFG, JSON.stringify({ url: flashCfg.url }));   // never the key
  function loadAce() {
    try {
      const c = JSON.parse(lsGet(ACECFG) || 'null');
      if (c && typeof c === 'object') {
        if (typeof c.url === 'string' && Ace.podOrigin(c.url)) aceCfg.url = Ace.podOrigin(c.url);
        if (typeof c.model === 'string' && /^[\w.\-]{0,80}$/.test(c.model)) aceCfg.model = c.model;
        if (Number.isInteger(c.steps) && c.steps >= 1 && c.steps <= 200) aceCfg.steps = c.steps;
      }
    } catch (_) {}
    const k = lsGet(ACEKEY);
    if (k) { aceKeyVal = k; $('aceKey').value = k; $('aceRemember').checked = true; }
    $('acePodUrl').value = aceCfg.url; $('aceSteps').value = aceCfg.steps || '';
    setModelOptions([], aceCfg.model);
  }
  const saveAce = () => lsSet(ACECFG, JSON.stringify(aceCfg));
  /* Fill the model menu: Pod default, then the pod's loaded models, then models on its disk and the ones
     spec_to_suno offers (Ace.ACE.KNOWN_MODELS), then the saved choice even when not listed. `checked` is
     true once Check pod has answered, so unlisted models can be marked "not loaded on the pod". */
  function setModelOptions(loaded, selected, available, checked) {
    loaded = loaded || [];
    const others = [...new Set([].concat(available || [], Ace.ACE.KNOWN_MODELS, selected ? [selected] : []))].filter(n => !loaded.includes(n));
    const opt = (n, note) => `<option value="${esc(n)}">${esc(n)}${/turbo/i.test(n) ? ' (fast)' : ''}${note}</option>`;
    $('aceModel').innerHTML = '<option value="">Pod default</option>'
      + loaded.map(n => opt(n, ' (loaded)')).join('')
      + others.map(n => opt(n, checked ? ' (not loaded on the pod)' : '')).join('');
    $('aceModel').value = selected || '';
  }
  const aceReady = () => !!Ace.podOrigin(aceCfg.url) && !!aceKeyVal;
  // Mark the Settings button when the chosen engine has no credentials yet.
  const flashReady = () => !!Flash.origin(flashCfg.url) && !!flashKeyVal;
  function renderKeyMarker() {
    const need = isAce() ? !aceReady() : isFlash() ? !flashReady() : !apiKey, b = $('setBtn');
    $('keyDot').hidden = !need;
    b.classList.toggle('needs-key', need);
    if (need) b.setAttribute('aria-label', 'API keys & settings: ' + (isAce() ? (Ace.podOrigin(aceCfg.url) ? 'pod API key needed' : 'pod address and key needed')
      : isFlash() ? (Flash.origin(flashCfg.url) ? 'Flash key needed' : 'Flash address and key needed') : 'Gemini API key needed'));
    else b.removeAttribute('aria-label');
  }
  function openSettings(focusId) {
    $('setPanel').hidden = false; $('setBtn').setAttribute('aria-expanded', true);
    if (focusId) $(focusId).focus();
  }
  // ---------- ACE-Step LoRA switch ----------
  /* The LoRA is a server-wide setting on the pod, not part of a song. Rules (from the LoRA handoff):
     read the real state when the page opens; on Generate, set strength (when on) and the toggle right before
     each song is submitted, one song at a time; if setting it fails, the song is not sent; the trigger word
     goes only into the prompt that is sent, never into the text box. */
  const LORA = () => Ace.loraById(S.loraId);
  const loraUsable = () => isAce() && loraSrv.state === 'ready';
  // The prompt actually sent to the pod: trigger word in front while the LoRA is on, taken out while it is off.
  const sendPrompt = (p, on) => Ace.withTrigger(p, LORA().trigger, !!on);
  // A pod that answered with an error (HTTP 4xx/5xx, a failed wrapped reply) is "error", not "unreachable";
  // only network, CORS and stopped-pod (HTML) failures are "unreachable". A refused key says so in its message.
  const modelNotLoaded = e => !!e && e.status === 500 && /not initiali[sz]ed/i.test(e.detail || e.message || '');
  const loraFailState = e => modelNotLoaded(e) ? 'notinit' : (e && (e.code === 'tool_error' || e.code === 'key')) ? 'error' : 'unreachable';
  async function refreshLora() {
    const seq = ++loraSeq;
    if (!aceReady()) { loraSrv = { state: 'nocreds', msg: '' }; renderLora(); return; }
    loraSrv = { state: 'checking', msg: '' }; renderLora();
    try {
      const st = await Ace.loraStatus(aceCfg.url, aceKeyVal);
      if (seq !== loraSeq) return;                                  // a newer check is running
      const L = LORA();
      if (!st.loaded) loraSrv = { state: 'notloaded', msg: '' };
      else if (st.adapters.length && !st.adapters.includes(L.adapter)) loraSrv = { state: 'notloaded', msg: 'The pod has ' + st.adapters.join(', ') + ', not ' + L.adapter + '.' };
      else {
        loraSrv = { state: 'ready', msg: '' };
        S.loraOn = st.on;                                             // the pod's real state wins over the saved one
        const sc = Number.isFinite(+st.scales[L.adapter]) ? +st.scales[L.adapter] : st.scale;
        if (Number.isFinite(sc) && sc >= 0 && sc <= 1) S.loraScale = Math.round(sc * 100) / 100;
      }
    } catch (e) {
      if (seq !== loraSeq) return;
      loraSrv = { state: loraFailState(e), msg: e.message || String(e) };
    }
    applyLoraControls(); renderLora(); saveUI();
  }
  function applyLoraControls() { $('loraOn').checked = S.loraOn; $('loraScale').value = S.loraScale; }
  function renderLora() {
    const ace = isAce(), L = LORA(), ready = loraUsable(), on = ready && S.loraOn;
    $('loraRow').hidden = !ace;
    $('loraName').textContent = L.name;
    $('loraOn').disabled = !ready || busy;
    $('loraOn').closest('.check-line').classList.toggle('disabled', !ready);
    $('loraState').textContent = {
      nocreds: 'Add the pod address and key in API keys & settings to use it.',
      checking: 'Checking the LoRA on the pod…',
      ready: on ? 'On: the pod uses this style add-on for your songs.' : 'Off. Tick to use this style add-on.',
      notloaded: 'LoRA not loaded on server.' + (loraSrv.msg ? ' ' + loraSrv.msg : ''),
      unreachable: 'The server isn’t reachable, so the LoRA can’t be switched. ' + (loraSrv.msg || ''),
      // ACE-Step loads its model on the first song unless the pod sets ACESTEP_NO_INIT=false.
      notinit: 'The pod hasn’t loaded its model yet (ACE-Step loads it on the first song), so the LoRA can’t be switched. Generate once with the switch off; it becomes available afterwards. To load the model at start-up instead, set ACESTEP_NO_INIT=false on the pod.',
      // The pod answered, but with an error.
      error: 'The pod couldn’t report its LoRA, so the switch is off for now: ' + (loraSrv.msg || '') + ' Press Check pod to try again.'
    }[loraSrv.state] || '';
    $('loraScaleRow').hidden = !on;
    $('loraScaleV').textContent = S.loraScale.toFixed(2);
    // Note under the prompt box about the trigger word, which only goes into the prompt that is sent.
    const typed = $('prompt').value, has = Ace.withTrigger(typed, L.trigger, false) !== typed.trim();
    const note = $('loraNote');
    note.hidden = !ace || (!on && !has);
    note.innerHTML = on ? `Adds: <code>${esc(L.trigger)}</code> (the LoRA’s trigger word, at the start of the prompt that is sent)`
      : `Leaves out <code>${esc(L.trigger)}</code>: the LoRA is off, so its trigger word isn’t sent.`;
  }
  /* Run before an ACE-Step Generate: re-read the pod's LoRA state, then say what to send with each song.
     Returns { apply: {on, scale, adapter} | null, on }. Throws (and nothing is sent) when the switch can't
     be honoured. */
  async function loraPlanForRun() {
    const L = LORA();
    let st;
    try { st = await Ace.loraStatus(aceCfg.url, aceKeyVal); }
    catch (e) {
      /* ACE-Step loads its model lazily (unless ACESTEP_NO_INIT=false): until the first song, every LoRA route
         answers 500 "Model not initialized". A model that isn't loaded can't have a LoRA active, so with the
         switch off the song is sent with no LoRA requests (and loads the model); with it on, nothing is sent. */
      if (modelNotLoaded(e)) {
        loraSrv = { state: 'notinit', msg: '' }; renderLora();
        if (S.loraOn) throw new Error('The pod hasn’t loaded its model yet, so the LoRA can’t be on and nothing was sent. Turn the switch off and generate once to load the model, then the LoRA switch becomes available.');
        return { apply: null, on: false };
      }
      loraSrv = { state: loraFailState(e), msg: e.message || '' }; renderLora(); throw new Error('Couldn’t read the LoRA state from the pod, so nothing was sent. ' + (e.message || '')); }
    const loaded = st.loaded && (!st.adapters.length || st.adapters.includes(L.adapter));
    if (!loaded) {
      loraSrv = { state: 'notloaded', msg: st.loaded ? 'The pod has ' + st.adapters.join(', ') + ', not ' + L.adapter + '.' : '' }; renderLora();
      if (S.loraOn) throw new Error('The LoRA is switched on here, but it isn’t loaded on the server, so nothing was sent. Restart the pod with the LoRA, or turn the switch off.');
      return { apply: null, on: false };                            // nothing to switch; the trigger word is left out
    }
    loraSrv = { state: 'ready', msg: '' }; renderLora();
    return { apply: { on: S.loraOn, scale: S.loraScale, adapter: L.adapter }, on: S.loraOn };
  }

  /* Steps left blank follow the model: 8 for turbo, 50 for others. With "Pod default" that means the pod's
     default model, which Randomash learns from the pod (Ace.status -> /v1/model_inventory, which answers even
     before the pod has loaded its model). Learned quietly when the page opens, on switching to ACE-Step and on a
     new pod address or key, and once more before Generate if still unknown, so a reload never falls back to 50. */
  let defaultModelAsk = null;
  function learnDefaultModel() {
    if (!aceReady()) return Promise.resolve('');
    if (defaultModelAsk) return defaultModelAsk;
    defaultModelAsk = Ace.status(aceCfg.url, aceKeyVal).then(r => {
      aceDefaultModel = r.defaultModel || '';
      setModelOptions(r.models, aceCfg.model, r.available, true);
      return aceDefaultModel;
    }).catch(() => '').finally(() => { defaultModelAsk = null; renderSteps(); });
    return defaultModelAsk;
  }
  // The Steps box shows what "auto" will actually send.
  function renderSteps() {
    const m = aceModelNow() || aceDefaultModel;
    $('aceSteps').placeholder = m ? `Auto: ${Ace.stepsFor(m)} (for ${m})` : 'Auto: 8 for turbo, 50 otherwise';
  }

  /* Flash request for one call: the description is the call's prompt; lyrics only on the parts that sing. */
  const flashBody = c => Flash.requestBody({ caption: c.prompt, lyrics: c.lyrics || '', duration: S.flashSeconds, seed: S.seed, bpm: S.tempo, keyscale: Mix.specKey(S) });
  const aceModelNow = () => aceCfg.model || '';
  function aceBody(prompt) {
    return Ace.requestBody({ prompt, duration: S.aceSeconds, seed: S.seed, bpm: S.tempo, keyScale: Mix.specKey(S),
      model: aceModelNow(), steps: aceCfg.steps || Ace.stepsFor(aceModelNow() || aceDefaultModel) });
  }

  // ---------- prepay balance (estimate) ----------
  /* { amount: what AI Studio showed, spent: estimated cost of clips since then, setAt } in
     localStorage. Kept separately from history so deleting runs never "refunds" money. */
  function balGet() {
    try { const b = JSON.parse(lsGet(BALKEY) || 'null'); return b && Number.isFinite(b.amount) && Number.isFinite(b.spent) ? b : null; }
    catch (_) { return null; }
  }
  const balLeft = () => { const b = balGet(); return b ? Math.round((b.amount - b.spent) * 100) / 100 : null; };
  function balSpend(usd) { const b = balGet(); if (!b) return; b.spent = Math.round((b.spent + usd) * 10000) / 10000; lsSet(BALKEY, JSON.stringify(b)); renderBalance(); }
  const money = v => (v < 0 ? '−$' : '$') + Math.abs(v).toFixed(2);

  function renderBalance() {
    const b = balGet(), left = balLeft(), badge = $('balBadge'), unit = unitCost();
    $('balClear').hidden = !b;
    if (!b) {
      badge.textContent = 'Set balance';
      badge.className = 'bal unset';
      badge.setAttribute('aria-label', 'No prepay balance set. Click to enter the balance from AI Studio.');
      $('balState').textContent = 'Enter the balance AI Studio shows. The app subtracts its estimated cost for each clip and shows what’s left next to Current mix. Only this browser stores it.';
      renderCost(); return;
    }
    const clips = Math.max(0, Math.floor(left / unit + 1e-9));
    badge.hidden = false;
    badge.textContent = left > 0 ? `≈ ${money(left)} left` : `≈ ${money(left)} · top up`;
    badge.className = 'bal' + (left <= 0 ? ' out' : left < unit * 10 ? ' low' : '');
    const what = S.length !== 'clip' ? 'song' : 'clip';
    badge.setAttribute('aria-label', `Estimated prepay balance ${money(left)}, about ${clips} ${what}s. Click to update.`);
    const when = new Date(b.setAt);
    $('balState').textContent = `Set to ${money(b.amount)} on ${when.toLocaleDateString()} ${when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. `
      + `Since then about ${money(b.spent)} spent, so roughly ${money(left)} (${clips} ${what}${clips === 1 ? '' : 's'} at the current length) left. `
      + 'This is an estimate: re-enter the figure from AI Studio now and then.';
    renderCost();
  }

  // ---------- controls ----------
  function buildControls() {
    $('mood').innerHTML = Mix.MOODS.map(m => `<option value="${m}">${m[0].toUpperCase() + m.slice(1)}</option>`).join('');
    const kf = { major: 'Major', minor: 'Minor', modal: 'Modal', ambiguous: 'Ambiguous' };
    $('keyFeel').innerHTML = Object.keys(kf).map(k => `<label><input type="radio" name="keyFeel" value="${k}"><span>${kf[k]}</span></label>`).join('');
    $('root').innerHTML = '<option value="">Any key (Lyria chooses)</option>' + Mix.KEY_ROOTS.map(r => `<option value="${r.id}">${r.ui}</option>`).join('');
    $('mode').innerHTML = '<option value="">Any mode (Lyria chooses)</option>' + Mix.MODES.map(m => `<option value="${m.id}">${m.name} · ${m.mood}</option>`).join('');
    $('engineSeg').innerHTML = [['lyria', 'Lyria 3 · Google'], ['ace', 'ACE-Step · your pod'], ['flash', 'Flash · your pod']].map(([k, t]) =>
      `<label><input type="radio" name="engine" value="${k}"><span>${esc(t)}</span></label>`).join('');
    $('aceDur').min = Ace.ACE.DURATION.min; $('aceDur').max = Ace.ACE.DURATION.max; $('aceDur').step = Ace.ACE.DURATION.step;
    $('flashDur').min = Flash.FLASH.DURATION.min; $('flashDur').max = Flash.FLASH.DURATION.max; $('flashDur').step = Flash.FLASH.DURATION.step;
    $('flashLyrics').maxLength = Flash.FLASH.TEXT_MAX;
    $('lengthSeg').innerHTML = Object.entries(Lyria.LYRIA.LENGTHS).map(([k, L]) =>
      `<label><input type="radio" name="length" value="${k}"><span>${esc(L.label)} · ${esc(L.detail)} · $${L.costUsd.toFixed(2)}</span></label>`).join('');
    const ar = { none: 'None', buildup: 'Build-up', drop: 'Drop', stripped: 'Stripped-down', loop: 'Loop-friendly' };
    $('arr').innerHTML = Object.keys(ar).map(k => `<option value="${k}">${ar[k]}</option>`).join('');
  }

  function buildPicker() {
    $('families').innerHTML = IDX.families.map((f, index) => `
      <details class="fam"${index < 2 ? ' open' : ''} data-fam="${f.id}">
        <summary>${esc(f.name)} <span class="n">${f.genres.length}</span><span class="sel" hidden></span></summary>
        <div class="chips">${f.genres.map(g => `<button type="button" class="chip" data-id="${g.id}" aria-pressed="false" aria-label="${esc(g.name)}">${esc(g.label || g.name)}</button>`).join('')}</div>
      </details>`).join('');
  }

  function applyStateToControls() {
    $('tempo').value = S.tempo; $('energy').value = S.energy; $('mood').value = S.mood; $('arr').value = S.arrangement; $('root').value = S.root; $('mode').value = S.mode;
    const r = document.querySelector(`#keyFeel input[value="${S.key}"]`); if (r) r.checked = true;
    const l = document.querySelector(`#lengthSeg input[value="${S.length}"]`); if (l) l.checked = true;
    const en = document.querySelector(`#engineSeg input[value="${S.engine}"]`); if (en) en.checked = true;
    $('aceDur').value = S.aceSeconds; $('flashDur').value = S.flashSeconds; $('flashLyrics').value = S.flashLyrics;
    $('seed').value = S.seed; $('seedRandom').checked = S.seedRandom; $('autoMatch').checked = S.autoMatch;
    $('vocals').checked = S.vocals; $('stems').checked = S.stems; $('split').checked = S.split; $('dry').checked = S.dry;
    if (S.promptEdited) $('prompt').value = S.prompt;
  }

  // ---------- selection ----------
  function toggleGenre(id) {
    const i = S.genres.indexOf(id);
    const oldPrimary = S.genres[0];
    if (i >= 0) S.genres.splice(i, 1); else S.genres.push(id);
    if (S.genres[0] !== oldPrimary) primaryChanged();
    renderAll();
  }
  function makePrimary(id) {
    S.genres = [id].concat(S.genres.filter(x => x !== id));
    primaryChanged(); renderAll();
  }
  function setGenres(ids) { S.genres = ids.slice(); primaryChanged(); renderAll(); }
  function primaryChanged() {
    const p = IDX.byId[S.genres[0]];
    if (p) { S.tempo = Mix.defaultTempo(p); tempoTouched = false; $('tempo').value = S.tempo; }
  }

  // ---------- render ----------
  function renderAll() { renderChips(); renderMix(); renderControls(); renderPrompt(); renderCost(); renderKeyMarker(); saveUI(); mixChanged(); }

  // ---------- "Heard before": play a saved clip when the mix matches a past run ----------
  /* A match is a past run with the same SET of genres (order doesn't matter; mood, tempo etc. don't count) that
     has a full-mix clip stored in this browser (stems and trims are left out). With several, one is picked at
     random; Another picks a different one. It starts half a second after the selection settles, never on page
     load or when a run is restored from History, and stops when the mix changes, on Generate, or when another
     player starts. Browsers may refuse to start sound on their own; then the row waits for a press on ▶. */
  const heard = { key: '', audio: null, url: '', matches: [], cur: -1, timer: 0, seq: 0 };
  const genreKey = ids => ids.slice().sort().join('|');
  function stopHeard(hide) {
    clearTimeout(heard.timer); heard.seq++;
    if (heard.audio) { heard.audio.pause(); if (playing === heard.audio) playing = null; heard.audio = null; }
    if (heard.url) { URL.revokeObjectURL(heard.url); heard.url = ''; }
    $('heardPlay').textContent = '▶'; $('heardProg').style.width = '0';
    if (hide) $('heard').hidden = true;
  }
  // Called on every render: acts only when the set of genres changed.
  function mixChanged() {
    const key = genreKey(S.genres);
    if (key === heard.key) return;
    heard.key = key; stopHeard(true);
    if (!S.autoMatch || !S.genres.length || busy) return;
    heard.timer = setTimeout(() => playMatch(key, false), 500);
  }
  async function matchesFor(key) {
    let runs = [];
    try { runs = await Store.allRuns(); } catch (_) { return []; }
    const out = [];
    for (const r of runs) if (r.genres && genreKey(r.genres) === key)
      for (const f of r.files || []) if (f.role === 'mix') out.push({ run: r, file: f });
    return out;
  }
  async function playMatch(key, another) {
    const seq = ++heard.seq;
    let ms = await matchesFor(key);
    if (seq !== heard.seq || key !== heard.key) return;              // the mix changed meanwhile
    // Pick at random, avoiding the one just heard when there's a choice; skip clips whose audio is gone.
    const last = another && heard.matches[heard.cur] ? heard.matches[heard.cur].run.id : null;
    let pool = ms.filter(m => m.run.id !== last); if (!pool.length) pool = ms;
    let blob = null, pick = null;
    while (pool.length && !blob) {
      pick = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
      blob = await Store.getAudio(pick.run.id, pick.file.role).catch(() => null);
      if (!blob) ms = ms.filter(m => m !== pick);
    }
    if (seq !== heard.seq || key !== heard.key) return;
    if (!blob) { stopHeard(true); return; }
    const prevSeq = heard.seq;
    stopHeard(false); heard.seq = prevSeq;                              // stop the old clip but keep this request current
    heard.matches = ms; heard.cur = ms.indexOf(pick);
    const r = pick.run, when = new Date(r.timestamp);
    $('heardWhat').textContent = '· ' + when.toLocaleDateString() + ' · ' + engineName(r.engine)
      + (r.sliders && r.sliders.mood ? ' · ' + r.sliders.mood : '') + (ms.length > 1 ? ` · ${heard.cur + 1} of ${ms.length} matches` : '');
    $('heardNext').hidden = ms.length < 2;
    $('heard').hidden = false;
    heard.url = URL.createObjectURL(blob);
    const a = heard.audio = new Audio(heard.url);
    a.addEventListener('timeupdate', () => { if (a.duration) $('heardProg').style.width = (a.currentTime / a.duration * 100) + '%'; });
    a.addEventListener('play', () => { $('heardPlay').textContent = '❚❚'; $('heardPlay').setAttribute('aria-label', 'Pause the clip from your history'); });
    a.addEventListener('pause', () => { $('heardPlay').textContent = '▶'; $('heardPlay').setAttribute('aria-label', 'Play the clip from your history'); });
    a.addEventListener('ended', () => { $('heardProg').style.width = '100%'; });
    startHeard();
  }
  function startHeard() {
    const a = heard.audio; if (!a) return;
    stopLoop(); if (playing && playing !== a) playing.pause();
    playing = a;
    a.play().catch(() => { $('heardWhat').textContent += ' · press ▶ to listen'; });   // autoplay refused by the browser
  }

  function renderChips() {
    const pos = {}; S.genres.forEach((id, i) => pos[id] = i + 1);
    document.querySelectorAll('.chip').forEach(b => {
      const on = !!pos[b.dataset.id];
      b.setAttribute('aria-pressed', on);
      // Short label inside its family (e.g. "thrash" under Metal); the mix bar and prompt use the full name.
      const g = IDX.byId[b.dataset.id], name = g.label || g.name;
      b.innerHTML = on ? `${esc(name)}<span class="ord" aria-label="position ${pos[b.dataset.id]}">${pos[b.dataset.id]}</span>` : esc(name);
    });
    document.querySelectorAll('details.fam').forEach(d => {
      const n = d.querySelectorAll('.chip[aria-pressed="true"]').length, s = d.querySelector('.sel');
      s.hidden = !n; s.textContent = n + ' selected';
    });
  }

  function renderMix() {
    const gs = S.genres.map(id => IDX.byId[id]);
    $('mixChips').innerHTML = gs.length ? gs.map((g, i) => `
      <span class="mchip${i ? '' : ' primary'}">
        <span class="role">${i ? 'secondary' : 'primary'}</span>${esc(g.name)}
        ${i ? `<button type="button" data-primary="${g.id}" title="Make primary" aria-label="Make ${esc(g.name)} primary">↑</button>` : ''}
        <button type="button" data-remove="${g.id}" title="Remove" aria-label="Remove ${esc(g.name)}">×</button>
      </span>`).join('') : '<span class="empty">Click genres below, or press Surprise me. The first one you pick leads the mix.</span>';
    $('tooMany').hidden = gs.length <= 4;
    const c = $('clash');
    if (gs.length > 1) {
      const v = Mix.mixClash(gs);
      c.hidden = false;
      c.className = 'clash ' + (v < 0.4 ? 'lo' : v <= 0.7 ? 'mid' : 'hi');
      c.textContent = 'clash ' + v.toFixed(2) + ' · ' + (v < 0.4 ? 'smooth' : v <= 0.7 ? 'interesting' : 'chaotic');
      c.title = 'Average pair clash, 0–1. Surprise me aims for 0.4–0.7.';
    } else c.hidden = true;
  }

  function renderControls() {
    $('tempoV').textContent = S.tempo; $('energyV').textContent = Mix.energyWord(S.energy);
    const p = IDX.byId[S.genres[0]];
    $('tempoHint').textContent = p ? `Typical for ${p.name}: ${p.bpm[0]}–${p.bpm[1]} BPM` : 'Pick a genre to set a typical tempo.';
    $('tempoReset').hidden = !p || S.tempo === Mix.defaultTempo(p);
    $('seed').disabled = false;
    $('split').disabled = !S.stems;
    document.body.classList.toggle('dry', S.dry);
    $('modeRow').hidden = S.key !== 'modal';
    const ace = isAce(), flash = isFlash();
    $('lengthWrap').hidden = ace || flash; $('aceDurRow').hidden = !ace; $('flashDurRow').hidden = !flash; $('vocalsRow').hidden = ace;
    $('vocalsHint').textContent = flash ? 'Flash sings the lyrics you write below. Off, or with no lyrics, the track is instrumental.' : 'Lyria sings, writing its own lyrics. Off, the track is instrumental.';
    $('flashLyricsRow').hidden = !(flash && S.vocals);
    renderFlashText();
    renderLora();
    $('aceDurV').textContent = clock(S.aceSeconds);
    $('aceDur').setAttribute('aria-valuetext', clock(S.aceSeconds));
    $('flashDurV').textContent = clock(S.flashSeconds);
    $('flashDur').setAttribute('aria-valuetext', clock(S.flashSeconds));
    $('promptLbl').textContent = ace ? 'ACE-Step tags' : flash ? 'Flash description' : 'Lyria prompt';
    $('lengthNote').textContent = S.length === 'song4'
      ? 'Lyria 4: $0.10 a song, up to 5 minutes (the prompt asks for about 3), a few minutes to make. No seed. With Stems, the parts are cut from the mix by Lyria 4 itself, so they line up with it ($0.10 each).'
      : S.length === 'full'
      ? 'Full songs cost twice as much and take longer to generate. There is no exact-length setting; the model decides, typically 2–3 minutes.'
      : 'Clips are always 30 seconds. Use Trim on a result to cut a shorter loop (the full clip is still billed).';
  }

  function composed() { return isAce() ? Mix.aceTags(IDX, S) : Mix.composePrompt(IDX, ps()); }   // for Flash ps() has no length clause

  /* Flash: description and lyrics share one 4096-character limit. The count and the note under the lyrics box. */
  const flashTextLen = () => Flash.textLength($('prompt').value.trim(), vocalsOn() ? flashWords() : '');
  const flashOver = () => isFlash() && flashTextLen() > Flash.FLASH.TEXT_MAX;
  function renderFlashText() {
    if (!isFlash()) return;
    const n = flashTextLen(), max = Flash.FLASH.TEXT_MAX, c = $('flashCount');
    c.textContent = `${n} of ${max} characters (description + lyrics)`;
    c.style.color = n > max ? 'var(--warn)' : '';
    $('flashNote').hidden = !(S.vocals && !flashWords());
  }
  // Keep an edited prompt's voice clause in step with Vocals and the lyrics (as Length does for its wording).
  function syncVoice() {
    if (S.promptEdited && Mix.voiceIn(S.prompt)) { S.prompt = Mix.setVoice(S.prompt, vocalsOn() ? primaryVocals() : Mix.VOICE.off); $('prompt').value = S.prompt; }
  }

  function renderPrompt() {
    const ex = { ...ps(), genres: EXAMPLE_GENRES, tempo: Mix.defaultTempo(IDX.byId[EXAMPLE_GENRES[0]]) };
    $('prompt').placeholder = isAce() ? Mix.aceTags(IDX, ex) : Mix.composePrompt(IDX, ex);
    if (!S.promptEdited) { S.prompt = composed(); $('prompt').value = S.prompt; }
    const st = $('promptState');
    st.textContent = S.promptEdited ? 'Edited' : S.genres.length ? 'Live' : 'Example preview';
    st.classList.toggle('edited', S.promptEdited);
    $('promptReset').hidden = !S.promptEdited;
    renderFlashText();
    renderLora();
  }

  function plannedCalls() {
    if (!S.stems || S.split) return 1;
    return Mix.rolesFor(ps()).length + (isL4() ? 1 : 0);   // Lyria 4: the mix, then one isolate edit per part
  }
  /* Enable Generate unless a run is going or there is nothing to send, and say why when it's off for a reason
     the person can fix (a run in progress already shows its own status and a Cancel button). */
  function renderGen() {
    const empty = !$('prompt').value.trim(), over = flashOver();
    $('gen').disabled = busy || empty || over;
    const note = $('genNote');
    note.hidden = busy || !(empty || over);
    note.textContent = over ? `The description and lyrics are ${flashTextLen()} characters together; Flash takes at most ${Flash.FLASH.TEXT_MAX}. Shorten one of them.`
      : !S.genres.length ? 'Pick at least one genre to generate.'
      : 'The prompt is empty. Type one, or press Reset to composed prompt.';
  }
  function renderCost() {
    if (isAce() || isFlash()) {
      $('cost').textContent = (S.dry ? 'Dry run: no request sent. ' : '') + 'Runs on your ' + (isFlash() ? 'Flash' : 'ACE-Step') + ' pod. No per-clip charge; RunPod bills the pod by the hour while it runs.';
      renderGen();
      $('specDl').disabled = !S.genres.length;
      $('simGo').disabled = !!simCtl || !S.genres.length;
      return;
    }
    const n = plannedCalls(), usd = n * unitCost(), what = S.length !== 'clip' ? 'song' : 'clip';
    $('cost').textContent = S.dry
      ? `Dry run: no API call. A live run would be ${n} ${what}${n > 1 ? 's' : ''}, about $${usd.toFixed(2)}.`
      : `Estimated cost: about $${usd.toFixed(2)} (${n} ${what}${n > 1 ? 's' : ''} × $${unitCost().toFixed(2)})`
        + (balLeft() != null ? ` · leaves about ${money(balLeft() - usd)}` : '');
    renderGen();
    $('specDl').disabled = !S.genres.length;
    $('simGo').disabled = !!simCtl || !S.genres.length;
  }

  function setStatus(text, kind, target = 'status') {
    const el = $(target);
    el.innerHTML = (kind === 'busy' ? '<span class="spin" aria-hidden="true"></span>' : '') + `<span>${esc(text || '')}</span>`;
    el.style.color = kind === 'err' ? 'var(--warn)' : '';
  }
  function showRefusal(title, msg) {
    const r = $('refusal');
    if (!title) { r.hidden = true; r.innerHTML = ''; return; }
    r.hidden = false; r.innerHTML = `<b>${esc(title)}</b>${esc(msg || '')}`;
  }

  // ---------- search ----------
  let foldMemo = null;
  function filter(q) {
    q = q.trim().toLowerCase();
    let any = false;
    if (q && !foldMemo) foldMemo = [...document.querySelectorAll('details.fam')].map(d => d.open);
    document.querySelectorAll('details.fam').forEach((d, i) => {
      const fam = IDX.families[i], famHit = q && fam.name.toLowerCase().includes(q);
      let hits = 0;
      d.querySelectorAll('.chip').forEach(b => {
        const g = IDX.byId[b.dataset.id];
        const hit = !q || famHit || g.name.toLowerCase().includes(q) || (g.label || '').toLowerCase().includes(q) || g.id.includes(q.replace(/\s+/g, '-'));
        b.classList.toggle('hidden', !hit); if (hit) hits++;
      });
      d.classList.toggle('hidden', !hits);
      if (q && hits) d.open = true;
      if (hits) any = true;
    });
    if (!q && foldMemo) { document.querySelectorAll('details.fam').forEach((d, i) => d.open = foldMemo[i]); foldMemo = null; }
    $('noMatch').hidden = any;
  }

  // ---------- wiring ----------
  function wire() {
    $('families').addEventListener('click', e => { const b = e.target.closest('.chip'); if (b) toggleGenre(b.dataset.id); });
    $('mixChips').addEventListener('click', e => {
      const r = e.target.closest('[data-remove]'), p = e.target.closest('[data-primary]');
      if (r) toggleGenre(r.dataset.remove); else if (p) makePrimary(p.dataset.primary);
    });
    $('surprise').onclick = () => setGenres(Mix.surprise(IDX));
    $('loadExample').onclick = () => {
      if ((S.genres.length || S.promptEdited) && !confirm('Replace the current mix and prompt with the example blend?')) return;
      S.promptEdited = false;
      setGenres(EXAMPLE_GENRES);
      $('mix-title').focus();
    };
    $('clear').onclick = () => { S.genres = []; renderAll(); };
    $('search').addEventListener('input', e => filter(e.target.value));
    $('search').addEventListener('keydown', e => {
      if (e.key === 'Enter') { const b = document.querySelector('.chip:not(.hidden)'); if (b && $('search').value.trim()) { toggleGenre(b.dataset.id); $('search').select(); } e.preventDefault(); }
      if (e.key === 'Escape') { $('search').value = ''; filter(''); }
    });
    $('foldAll').onclick = () => {
      const ds = [...document.querySelectorAll('details.fam')], open = ds.some(d => d.open);
      ds.forEach(d => d.open = !open); $('foldAll').textContent = open ? 'Expand all' : 'Collapse all';
    };

    $('tempo').oninput = e => { S.tempo = +e.target.value; tempoTouched = true; renderAll(); };
    $('tempoReset').onclick = () => primaryChanged() || renderAll();
    $('energy').oninput = e => { S.energy = +e.target.value; renderAll(); };
    $('mood').onchange = e => { S.mood = e.target.value; renderAll(); };
    $('keyFeel').onchange = e => { S.key = e.target.value; renderAll(); };
    $('root').onchange = e => { S.root = e.target.value; renderAll(); };
    $('mode').onchange = e => { S.mode = e.target.value; renderAll(); };
    $('arr').onchange = e => { S.arrangement = e.target.value; renderAll(); };
    $('engineSeg').onchange = e => {
      if (e.target.value === S.engine) return;
      S.engine = e.target.value;
      const reset = S.promptEdited;
      S.promptEdited = false;
      renderAll(); renderBalance();
      setStatus(reset ? 'Prompt rebuilt for ' + engineName(S.engine) + ': your edits to the other engine’s prompt were dropped.' : '');
      if (isAce()) { refreshLora(); if (!aceDefaultModel) learnDefaultModel(); }
    };
    $('aceDur').oninput = e => { S.aceSeconds = aceSecs(+e.target.value); renderControls(); saveUI(); };
    $('flashDur').oninput = e => { S.flashSeconds = flashSecs(+e.target.value); renderControls(); saveUI(); };
    $('flashLyrics').addEventListener('input', e => { S.flashLyrics = e.target.value; syncVoice(); renderAll(); });
    // The switch only changes what is sent on the next Generate; nothing goes to the pod until then.
    $('loraOn').onchange = e => { S.loraOn = e.target.checked; renderLora(); saveUI(); };
    $('loraScale').oninput = e => { S.loraScale = Math.max(0, Math.min(1, +e.target.value || 0)); renderLora(); saveUI(); };
    $('lengthSeg').onchange = e => {
      const from = LEN().promptLength;
      S.length = e.target.value;
      // Keep an edited prompt's length wording in step with the choice.
      if (S.promptEdited && S.prompt.includes(from)) { S.prompt = S.prompt.replace(from, LEN().promptLength); $('prompt').value = S.prompt; }
      renderAll(); renderBalance();
    };
    $('seed').onchange = e => { const v = Math.max(0, Math.min(2147483647, Math.floor(+e.target.value || 0))); S.seed = v; e.target.value = v; S.seedRandom = false; $('seedRandom').checked = false; saveUI(); };
    $('seedRoll').onclick = () => { S.seed = randSeed(); $('seed').value = S.seed; saveUI(); };
    $('seedRandom').onchange = e => { S.seedRandom = e.target.checked; saveUI(); };
    $('vocals').onchange = e => {
      S.vocals = e.target.checked;
      // Keep an edited prompt in step, as with Length: swap the voice clause for the primary genre's style.
      syncVoice();
      renderAll();
    };
    $('stems').onchange = e => { S.stems = e.target.checked; renderAll(); };
    $('split').onchange = e => { S.split = e.target.checked; renderAll(); if (S.split) pingSplitter(); };
    $('dry').onchange = e => { S.dry = e.target.checked; renderAll(); };

    $('prompt').addEventListener('input', e => {
      S.prompt = e.target.value; S.promptEdited = e.target.value !== composed();
      renderPrompt(); renderCost(); saveUI();
    });
    $('promptReset').onclick = () => { S.promptEdited = false; renderAll(); };

    $('gen').onclick = generate;
    $('specDl').onclick = downloadSpec;
    $('bands').value = S.bands || '';
    $('bands').addEventListener('input', e => { S.bands = e.target.value; saveUI(); });
    $('simGo').onclick = findSimilar;
    $('simCancel').onclick = () => { if (simCtl) simCtl.abort(); };
    $('simList').addEventListener('click', e => { const b = e.target.closest('[data-preview]'); if (b) togglePreview(b); });
    $('cancel').onclick = () => { if (abortCtl) abortCtl.abort(); splitCancel(); };

    // settings panel
    $('setBtn').onclick = () => { const p = $('setPanel'); p.hidden = !p.hidden; $('setBtn').setAttribute('aria-expanded', !p.hidden); };
    $('key').addEventListener('input', e => { apiKey = e.target.value.trim(); if ($('keyRemember').checked) lsSet(KEYKEY, apiKey || null); renderKeyMarker(); });
    $('keyRemember').onchange = e => lsSet(KEYKEY, e.target.checked && apiKey ? apiKey : null);
    $('keyShow').onclick = () => { const k = $('key'); k.type = k.type === 'password' ? 'text' : 'password'; $('keyShow').textContent = k.type === 'password' ? 'Show' : 'Hide'; };
    $('keyForget').onclick = () => { apiKey = ''; renderKeyMarker(); $('key').value = ''; $('keyRemember').checked = false; lsSet(KEYKEY, null); setStatus('Key removed from this page and from this browser’s storage.', null, 'settingsStatus'); };
    // ACE-Step pod settings. The key goes only to an address Ace.podOrigin approves (checked again in ace.js).
    const podErr = msg => { $('acePodErr').hidden = !msg; $('acePodErr').textContent = msg || ''; $('acePodUrl').setAttribute('aria-invalid', !!msg); };
    const POD_BAD = 'That address is not allowed. Use the pod’s https address, like https://<pod-id>-8000.proxy.runpod.net, or http://localhost:8000 for a pod on this computer. The key is never sent anywhere else.';
    const podUrlChanged = commit => {
      const v = $('acePodUrl').value.trim(), o = v ? Ace.podOrigin(v) : '';
      if (v && !o) { aceCfg.url = ''; podErr(POD_BAD); }
      else { aceCfg.url = o || ''; podErr(''); if (commit && o) $('acePodUrl').value = o; }
      saveAce(); renderKeyMarker();
    };
    $('acePodUrl').addEventListener('input', () => podUrlChanged(false));
    $('acePodUrl').addEventListener('change', () => podUrlChanged(true));
    $('aceKey').addEventListener('input', e => { aceKeyVal = e.target.value.trim(); if ($('aceRemember').checked) lsSet(ACEKEY, aceKeyVal || null); renderKeyMarker(); });
    // Re-read the LoRA state once a key or address has been entered (not on every keystroke).
    // A new address or key may be a different pod: forget its default model and ask again.
    $('aceKey').addEventListener('change', () => { aceDefaultModel = ''; renderSteps(); if (isAce()) { refreshLora(); learnDefaultModel(); } });
    $('acePodUrl').addEventListener('change', () => { aceDefaultModel = ''; renderSteps(); if (isAce()) { refreshLora(); learnDefaultModel(); } });
    $('aceRemember').onchange = e => lsSet(ACEKEY, e.target.checked && aceKeyVal ? aceKeyVal : null);
    $('aceKeyShow').onclick = () => { const k = $('aceKey'); k.type = k.type === 'password' ? 'text' : 'password'; $('aceKeyShow').textContent = k.type === 'password' ? 'Show' : 'Hide'; };
    $('aceKeyForget').onclick = () => { aceKeyVal = ''; $('aceKey').value = ''; $('aceRemember').checked = false; lsSet(ACEKEY, null); renderKeyMarker(); setStatus('Pod key removed from this page and from this browser’s storage.', null, 'settingsStatus'); };
    $('aceModel').onchange = e => { aceCfg.model = e.target.value; saveAce(); renderSteps(); };
    $('aceSteps').onchange = e => {
      const n = Math.round(+e.target.value);
      aceCfg.steps = e.target.value.trim() !== '' && n >= 1 && n <= 200 ? n : 0;
      e.target.value = aceCfg.steps || ''; saveAce();
    };
    $('aceCheck').onclick = async () => {
      const out = $('aceCheckOut'), say = (t, bad) => { out.textContent = t; out.style.color = bad ? 'var(--warn)' : ''; };
      podUrlChanged(true);
      if (!Ace.podOrigin(aceCfg.url)) { say('Enter the pod address first.', true); $('acePodUrl').focus(); return; }
      if (!aceKeyVal) { say('Paste the pod API key first.', true); $('aceKey').focus(); return; }
      $('aceCheck').disabled = true; say('Checking the pod…');
      try {
        const r = await Ace.status(aceCfg.url, aceKeyVal);
        aceDefaultModel = r.defaultModel;
        setModelOptions(r.models, aceCfg.model, r.available, true);
        renderSteps();
        say('Online. ' + (r.models.length ? 'Loaded: ' + r.models.join(', ') + (r.defaultModel ? ' (default ' + r.defaultModel + ')' : '') + '.' : 'The pod reports no loaded model yet; Pod default will be used.')
          + (r.available.length ? ' Also on the pod, not loaded: ' + r.available.join(', ') + '.' : ''));
        refreshLora();
      } catch (e) { say(e.message || String(e), true); }
      finally { $('aceCheck').disabled = false; }
    };
    $('aceCorsCopy').onclick = async () => {
      try { await navigator.clipboard.writeText(Ace.ACE.CORS_SNIPPET); setStatus('Command copied.', null, 'settingsStatus'); }
      catch (_) { const r = document.createRange(); r.selectNodeContents($('aceCorsCmd')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); setStatus('Select and copy the command shown.', null, 'settingsStatus'); }
    };
    // Flash settings. The key goes only to an address Flash.origin approves (checked again in flash.js).
    const flashErr = msg => { $('flashUrlErr').hidden = !msg; $('flashUrlErr').textContent = msg || ''; $('flashUrl').setAttribute('aria-invalid', !!msg); };
    const FLASH_BAD = 'That address is not allowed. Use the Flash proxy’s https address, like https://<pod-id>-8002.proxy.runpod.net, or http://localhost:8002 for a pod on this computer. The key is never sent anywhere else.';
    const flashUrlChanged = commit => {
      const v = $('flashUrl').value.trim(), o = v ? Flash.origin(v) : '';
      if (v && !o) { flashCfg.url = ''; flashErr(FLASH_BAD); }
      else { flashCfg.url = o || ''; flashErr(''); if (commit && o) $('flashUrl').value = o; }
      saveFlash(); renderKeyMarker();
    };
    $('flashUrl').addEventListener('input', () => flashUrlChanged(false));
    $('flashUrl').addEventListener('change', () => flashUrlChanged(true));
    $('flashKey').addEventListener('input', e => { flashKeyVal = e.target.value.trim(); if ($('flashRemember').checked) lsSet(FLASHKEY, flashKeyVal || null); renderKeyMarker(); });
    $('flashRemember').onchange = e => lsSet(FLASHKEY, e.target.checked && flashKeyVal ? flashKeyVal : null);
    $('flashKeyShow').onclick = () => { const k = $('flashKey'); k.type = k.type === 'password' ? 'text' : 'password'; $('flashKeyShow').textContent = k.type === 'password' ? 'Show' : 'Hide'; };
    $('flashKeyForget').onclick = () => { flashKeyVal = ''; $('flashKey').value = ''; $('flashRemember').checked = false; lsSet(FLASHKEY, null); renderKeyMarker(); setStatus('Flash key removed from this page and from this browser’s storage.', null, 'settingsStatus'); };
    $('flashCheck').onclick = async () => {
      const out = $('flashCheckOut'), say = (t, bad) => { out.textContent = t; out.style.color = bad ? 'var(--warn)' : ''; };
      flashUrlChanged(true);
      if (!Flash.origin(flashCfg.url)) { say('Enter the Flash address first.', true); $('flashUrl').focus(); return; }
      if (!flashKeyVal) { say('Paste the Flash key first.', true); $('flashKey').focus(); return; }
      $('flashCheck').disabled = true; say('Checking Flash…');
      try { const r = await Flash.status(flashCfg.url, flashKeyVal); say('Online. ' + (r.summary === 'online' ? '' : r.summary)); }
      catch (e) { say(e.message || String(e), true); }
      finally { $('flashCheck').disabled = false; }
    };
    const balSet = () => {
      const v = Math.round(parseFloat($('balIn').value) * 100) / 100;
      if (!Number.isFinite(v) || v < 0) { setStatus('Enter the balance as a number, for example 4.12.', 'err', 'settingsStatus'); $('balIn').focus(); return; }
      lsSet(BALKEY, JSON.stringify({ amount: v, spent: 0, setAt: new Date().toISOString() }));
      $('balIn').value = ''; renderBalance(); setStatus(`Balance set to ${money(v)}.`, null, 'settingsStatus');
    };
    $('balSet').onclick = balSet;
    $('balIn').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); balSet(); } });
    $('balClear').onclick = () => { lsSet(BALKEY, null); renderBalance(); };
    // The settings panel may be above the viewport when the balance button is used.
    $('balBadge').onclick = () => {
      $('setPanel').hidden = false; $('setBtn').setAttribute('aria-expanded', true);
      $('setPanel').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      $('balIn').focus({ preventScroll: true });
    };
    $('folderPick').onclick = async () => {
      try { await Store.chooseFolder(); await renderFolder(); setStatus('Output folder set. history.json written there.', null, 'settingsStatus'); }
      catch (e) { if (e.name !== 'AbortError') setStatus('Could not use that folder: ' + e.message, 'err', 'settingsStatus'); }
    };
    $('folderForget').onclick = async () => { await Store.forgetFolder(); await renderFolder(); };

    // history
    $('starOnly').onchange = renderHistory;
    // "Heard before" controls
    $('autoMatch').onchange = e => { S.autoMatch = e.target.checked; if (!S.autoMatch) stopHeard(true); saveUI(); };
    $('heardPlay').onclick = () => { const a = heard.audio; if (!a) return; if (a.paused) { if (a.ended) a.currentTime = 0; startHeard(); } else a.pause(); };
    $('heardNext').onclick = () => playMatch(heard.key, true);
    $('heardStop').onclick = () => stopHeard(true);
    $('histExport').onclick = async () => downloadBlob(new Blob([await Store.exportJSON()], { type: 'application/json' }), 'history.json');
    $('histImport').onchange = async e => {
      const f = e.target.files[0]; e.target.value = '';
      if (!f) return;
      try { const n = await Store.importJSON(await f.text()); setStatus(`Imported ${n} run${n === 1 ? '' : 's'}. Audio is not part of history.json, so imported runs from another browser have settings but no clips.`, null, 'historyStatus'); renderHistory(); }
      catch (err) { setStatus('Import failed: ' + err.message, 'err', 'historyStatus'); }
    };
    $('history').addEventListener('click', onHistoryClick);
    $('history').addEventListener('change', onHistoryChange);
    $('history').addEventListener('toggle', onHistoryToggle, true);
    wireEdit();
  }

  // ---------- output folder ----------
  async function initFolder() {
    if (!Store.folderSupported()) {
      $('folderPick').disabled = true;
      $('folderNote').textContent = 'This browser cannot write to a folder (that needs Chrome or Edge on a computer). Use the download links and Export history.json instead.';
      return;
    }
    await Store.loadFolder(); await renderFolder();
  }
  async function renderFolder() {
    const name = Store.folderName();
    $('folderForget').hidden = !name;
    if (!name) { $('folderState').textContent = 'Clips are kept in this browser and offered as downloads.'; return; }
    const ok = await Store.folderReady(false);
    $('folderState').innerHTML = `Saving to folder <b>${esc(name)}</b>` + (ok ? '.' : ' (permission needed: it will be asked on the next Generate).');
  }

  // ---------- generation ----------
  function runSlug() { return Mix.slug(S.genres.map(id => IDX.byId[id].name).join(' ')); }
  // Local time to the millisecond, so quick regenerations of the same mix never share a folder.
  function stamp(d) { const p = (n, w) => String(n).padStart(w || 2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`; }

  function buildCalls(prompt) {
    // Flash: only the full mix and the vocals-only part get the lyrics; instrument parts are instrumental.
    const words = isFlash() && vocalsOn() ? flashWords() : '';
    if (!S.stems || S.split) return [{ role: 'mix', label: 'Full mix', prompt, lyrics: words }];
    // Lyria 4: make the mix once, then isolate each part from it (edits chained to the mix, so they line up).
    if (isL4()) return [{ role: 'mix', label: 'Full mix', prompt, lyrics: '' }]
      .concat(Mix.rolesFor(ps()).map(r => ({ role: r.id, label: r.label, lyrics: '', prompt: Lyria.ISOLATE[r.id], fromMix: true })));
    return Mix.rolesFor(ps()).map(r => ({
      role: r.id, label: r.label, lyrics: r.id === 'vocals' ? words : '',
      prompt: isAce() ? (S.promptEdited ? Mix.aceRolePrompt(prompt, r) : Mix.aceTags(IDX, S, r))
        : S.promptEdited ? Mix.rolePromptFrom(prompt, r, primaryVocals()) : Mix.composePrompt(IDX, ps(), r)
    }));
  }

  function setBusy(on) {
    busy = on;
    renderGen();
    $('cancel').hidden = !on;
    $('surprise').disabled = on;
    renderLora();   // the LoRA switch is locked while a run is going, so it always shows what was sent
    renderEdit();
  }

  async function generate() {
    if (busy) return;
    const prompt = $('prompt').value.trim();
    if (!prompt) return;
    showRefusal(null);
    if (S.seedRandom) { S.seed = randSeed(); $('seed').value = S.seed; }
    const calls = buildCalls(prompt);
    const mode = !S.stems ? 'mix' : S.split ? 'mix+split' : 'stems';
    const ace = isAce(), flash = isFlash(), unit = ace || flash ? 0 : unitCost(), cost = calls.length * unit, length = S.length;

    if (S.dry) return dryRun(calls, mode, cost);
    if (ace) {
      if (!Ace.podOrigin(aceCfg.url)) { setStatus('Add your ACE-Step pod address (https://<pod-id>-8000.proxy.runpod.net) or turn on Dry run to preview requests.', 'err', 'settingsStatus'); setStatus('Add your pod address under API keys & settings first.', 'err'); openSettings('acePodUrl'); return; }
      if (!aceKeyVal) { setStatus('Add your pod API key under API keys & settings first.', 'err', 'settingsStatus'); setStatus('Add your pod API key first.', 'err'); openSettings('aceKey'); return; }
    } else if (flash) {
      if (!Flash.origin(flashCfg.url)) { setStatus('Add your Flash address (https://<pod-id>-8002.proxy.runpod.net) or turn on Dry run to preview requests.', 'err', 'settingsStatus'); setStatus(''); openSettings('flashUrl'); return; }
      if (!flashKeyVal) { setStatus('Add your Flash key under API keys & settings first.', 'err', 'settingsStatus'); setStatus(''); openSettings('flashKey'); return; }
      const long = calls.find(c => Flash.textLength(c.prompt, c.lyrics) > Flash.FLASH.TEXT_MAX);
      if (long) { setStatus(`${long.label}: the description and lyrics are over ${Flash.FLASH.TEXT_MAX} characters together. Shorten one of them.`, 'err'); return; }
    } else if (!apiKey) { setStatus('Add your Gemini API key or turn on Dry run to preview requests.', 'err', 'settingsStatus'); openSettings('key'); return; }
    const left = balLeft();
    if (!ace && !flash && left != null && left - cost < 0 &&
        !confirm(`This run costs about ${money(cost)}, but your estimated prepay balance is ${money(left)}.\n\nIf the balance has really run out, Google will refuse the request. Generate anyway?`)) {
      setStatus('Not generated. Update the balance under Settings if AI Studio shows more.'); return;
    }
    if (Store.folderName()) { try { await Store.folderReady(true); } catch (_) {} }

    // ACE-Step: read the pod's LoRA state first. If the switch can't be honoured, nothing is sent.
    let lora = { apply: null, on: false };
    if (ace) {
      setBusy(true);                                                  // no second Generate while this check runs
      // Steps on auto with Pod default: make sure the pod's default model is known, so turbo gets 8, not 50.
      if (!aceCfg.steps && !aceModelNow() && !aceDefaultModel) { setStatus('Asking the pod for its default model…', 'busy'); await learnDefaultModel(); }
      setStatus('Checking the LoRA on the pod…', 'busy');
      try { lora = await loraPlanForRun(); }
      catch (e) { setBusy(false); setStatus(e.message || String(e), 'err'); return; }
    }

    const now = new Date(), id = stamp(now) + '_' + runSlug();
    const run = {
      id, timestamp: now.toISOString(),
      genres: S.genres.slice(), genreNames: S.genres.map(g => IDX.byId[g].name),
      sliders: { tempo: S.tempo, energy: S.energy, mood: S.mood, key: S.key, root: S.root, mode: S.key === 'modal' ? S.mode : '', arrangement: S.arrangement },
      prompt, promptEdited: S.promptEdited, seed: S.seed, seedSent: true, model: ace ? (aceModelNow() || 'pod default') : flash ? Flash.FLASH.NAME : Lyria.modelFor(length), length, vocals: vocalsOn(), mode,
      engine: S.engine, ...(ace ? { durationSec: S.aceSeconds } : flash ? { durationSec: S.flashSeconds } : {}),
      ...(flash && vocalsOn() ? { lyrics: flashWords() } : {}),
      ...(ace ? { lora: lora.apply ? { id: LORA().id, name: LORA().name, on: lora.on, scale: lora.on ? S.loraScale : null, trigger: lora.on ? LORA().trigger : '' } : null } : {}),
      files: [], refusals: [], modelText: '', estCostUsd: +cost.toFixed(2), spentUsd: 0, rating: 0, starred: false, notes: ''
    };
    currentRunId = id;
    stopHeard(true);                                                  // a new song is on its way
    setBusy(true); abortCtl = new AbortController();
    const out = startResult(run, false);
    let mixId = null;                                                 // Lyria 4: the mix's interaction, for the stem edits
    try {
      for (let i = 0; i < calls.length; i++) {
        const c = calls[i];
        if (c.fromMix && !mixId) {                                    // no mix, nothing to isolate from
          run.refusals.push({ role: c.role, reason: 'NO_MIX', message: 'Skipped: the full mix did not come back, so there was nothing to isolate it from.' });
          continue;
        }
        setStatus(ace || flash ? `Generating ${c.label.toLowerCase()} (${i + 1} of ${calls.length}) on your ${flash ? 'Flash' : 'ACE-Step'} pod…`
          : `Generating ${c.label.toLowerCase()} (${i + 1} of ${calls.length}) · est. $${unit.toFixed(2)} for this ${length !== 'clip' ? 'song' : 'clip'}${length === 'full' ? ' (full songs can take a minute or more)' : length === 'song4' ? ' (Lyria 4 takes a few minutes)' : ''}…`, 'busy');
        const tag = ace || flash ? `${c.label} (${i + 1} of ${calls.length}): ` : '';
        try {
          const r = flash
            ? await Flash.generate({ base: flashCfg.url, key: flashKeyVal, body: flashBody(c), signal: abortCtl.signal, onStatus: t => setStatus(tag + t, 'busy') })
            : ace
            // The toggle goes right before each song (stems are separate songs); runs are one at a time, so no
            // other toggle is sent until this song has finished.
            ? await Ace.generate({ base: aceCfg.url, key: aceKeyVal, body: aceBody(sendPrompt(c.prompt, lora.on)), lora: lora.apply, signal: abortCtl.signal, onStatus: t => setStatus(tag + t, 'busy') })
            : await Lyria.generate({ key: apiKey, prompt: c.prompt, seed: S.seed, length, previousId: c.fromMix ? mixId : undefined, signal: abortCtl.signal, onStatus: t => setStatus(t, 'busy') });
          if (r.id) { if (c.role === 'mix') mixId = r.id; (run.lyriaIds = run.lyriaIds || {})[c.role] = r.id; }   // Google keeps them 55 days
          // A returned Lyria clip is billed; refusals and errors are assumed not to be. ACE-Step and Flash never touch the balance.
          if (!ace && !flash) { run.spentUsd = Math.round((run.spentUsd + unit) * 10000) / 10000; balSpend(unit); }
          run.model = r.model;
          if (!r.seedSent) run.seedSent = false;
          if (r.model === 'lyria-4') run.seedSent = false;          // Lyria 4 has no seed
          if (r.text && !run.modelText.split('\n').includes(r.text)) run.modelText = (run.modelText ? run.modelText + '\n' : '') + r.text;
          await addFile(run, c, new Blob([r.bytes], { type: r.mime }), r.mime, out);
        } catch (e) {
          if (e.refused) {
            run.refusals.push({ role: c.role, reason: e.reason || '', message: e.message });
            let message = e.message;
            if (c.role === 'mix' && calls.some(x => x.fromMix)) message += '\nThe parts are isolated from the mix, so they are skipped too.';
            else if (i < calls.length - 1) message += '\nContinuing with the remaining parts.';
            else if (e.reason !== 'RECITATION') message += '\nEdit the prompt and try again.';
            showRefusal(`${c.label}: refused`, message);
            if (calls.length === 1) break;
            continue;
          }
          throw e;
        }
      }
      if (mode === 'mix+split' && run.files.length) await splitRun(run, out);
      if (run.files.length) {
        await Store.putRun(run);
        addEditButton(run);
        setStatus(`Done: ${run.files.length} file${run.files.length > 1 ? 's' : ''} saved${Store.folderName() ? ' to ' + Store.folderName() + '/output/' + id : ' in this browser'}.` + (run.seedSent ? '' : run.model === 'lyria-4' ? ' Lyria 4 has no seed, so this run cannot be reproduced exactly.' : ' Note: the model did not accept a seed, so this run cannot be reproduced exactly.'));
      } else {
        out.card.hidden = true;
        setStatus(run.refusals.length ? 'Nothing generated.' : '', run.refusals.length ? 'err' : '');
      }
      // With vocals this is often the lyrics: keep line breaks, fold it when long.
      if (run.modelText) out.meta.insertAdjacentHTML('beforeend', run.modelText.length > 300 || run.modelText.split('\n').length > 4
        ? `<details class="modeltext"><summary>${run.vocals ? 'Lyrics and model note' : 'Model note'}</summary><div>${esc(run.modelText)}</div></details>`
        : `<p class="modeltext">Model note: ${esc(run.modelText)}</p>`);
    } catch (e) {
      setStatus(e.message || String(e), 'err');
      if (run.files.length) { await Store.putRun(run); }
    } finally {
      setBusy(false); abortCtl = null; renderCost(); saveUI(); renderHistory();
      if (ace) refreshLora();   // the first song may have loaded the pod's model, so the LoRA switch can become usable
    }
  }

  async function addFile(run, call, blob, mime, out) {
    const ext = Lyria.extFor(mime), name = call.role + '.' + ext, path = 'output/' + run.id + '/' + name;
    await Store.putAudio(run.id, call.role, blob);
    let saved = false;
    try { saved = await Store.writeRunFile(path, blob); } catch (e) { console.warn(e); }
    const f = { role: call.role, label: call.label, path, file: run.id + '_' + name, mime, bytes: blob.size, savedToFolder: saved, prompt: call.prompt };
    run.files.push(f);
    const p = player(blob, f, run);
    if (out.after) out.after.after(p); else out.clips.appendChild(p);
  }

  function dryRun(calls, mode, cost) {
    const card = $('resultCard');
    card.hidden = false;
    $('resultTitle').textContent = 'Dry run: nothing was sent';
    const ace = isAce(), flash = isFlash();
    $('resultMeta').textContent = `${calls.length} request${calls.length > 1 ? 's' : ''} · ` + (ace || flash ? 'no per-clip charge' : `about $${cost.toFixed(2)} if live`);
    if (flash) {
      const fb = Flash.origin(flashCfg.url) || '<your Flash address>';
      $('result').innerHTML = calls.map(c => `
      <div><b>${esc(c.label)}</b>
      <pre class="reqbox">${esc(`POST ${fb}/api/sessions\nAuthorization: Bearer ••••\n\n${JSON.stringify(flashBody(c), null, 2)}`)}</pre></div>`).join('')
        + '<p class="hint">Then the page asks <code>/api/sessions/{id}/events</code> every second or two until the song is complete, and downloads it from <code>/api/sessions/{id}/mp3</code>.</p>'
        + (mode === 'mix+split' ? '<p class="hint">Then the mix would be split into drums, bass and other by gp-master in this browser.</p>' : '');
      setStatus('Dry run: request shown below. Turn off Dry run to call your Flash pod.');
      console.info('[Randomash dry run]', calls);
      return;
    }
    if (isL4()) {
      $('result').innerHTML = calls.map(c => `
      <div><b>${esc(c.label)}</b>
      <pre class="reqbox">${esc(`POST ${Lyria.LYRIA.API}interactions\nx-goog-api-key: ••••\n\n${JSON.stringify(Lyria.requestBody4(c.prompt, c.fromMix ? '<the full mix’s interaction id>' : undefined), null, 2)}`)}</pre></div>`).join('')
        + '<p class="hint">Each request answers at once with an interaction id; the page then asks <code>GET interactions/{id}</code> every 5 seconds until the song is ready.'
        + (calls.some(c => c.fromMix) ? ' Each part is an edit of the full mix (<code>previous_interaction_id</code>), so it lines up with it.' : '') + '</p>'
        + (mode === 'mix+split' ? '<p class="hint">Then the mix would be split into drums, bass and other by gp-master in this browser.</p>' : '');
      setStatus('Dry run: request shown below. Turn off Dry run to call Lyria 4.');
      console.info('[Randomash dry run]', calls);
      return;
    }
    const url = Lyria.LYRIA.API + 'models/' + Lyria.modelFor(S.length) + ':generateContent';
    const base = Ace.podOrigin(aceCfg.url) || '<your pod address>', pod = base + '/release_task', L = LORA();
    // LoRA as it would be sent: off when the pod has reported it isn't loaded (nothing to switch then).
    const loraSent = ace && loraSrv.state !== 'notloaded' && loraSrv.state !== 'notinit', loraOn = loraSent && S.loraOn;
    const req = (path, body) => `POST ${esc(base + path)}\nAuthorization: Bearer ••••\n\n${esc(JSON.stringify(body, null, 2))}`;
    const loraSteps = !loraSent ? '' : (loraOn ? req('/v1/lora/scale', { scale: S.loraScale, adapter_name: L.adapter }) + '\n\n' : '') + req('/v1/lora/toggle', { use_lora: loraOn }) + '\n\n';
    $('result').innerHTML = (ace ? `<p class="hint">First <code>GET ${esc(base)}/v1/lora/status</code> reads the pod’s LoRA state. ${loraSent
        ? 'Then, right before each song below, the LoRA is set to match the switch:' : (loraSrv.state === 'notinit' ? 'The pod hasn’t loaded its model yet, so no LoRA requests are sent and the trigger word is left out (this song loads the model).' : 'The pod reported the LoRA isn’t loaded, so no LoRA requests are sent and the trigger word is left out.')}</p>` : '')
      + calls.map(c => `
      <div><b>${esc(c.label)}</b>
      <pre class="reqbox">${ace ? loraSteps + `POST ${esc(pod)}\nAuthorization: Bearer ••••\n\n${esc(JSON.stringify(aceBody(sendPrompt(c.prompt, loraOn)), null, 2))}`
        : `POST ${esc(url)}\nx-goog-api-key: ••••\n\n${esc(JSON.stringify(Lyria.requestBody(c.prompt, S.seed, Lyria.LYRIA.SEND_SEED), null, 2))}`}</pre></div>`).join('')
      + (ace ? '<p class="hint">Then the pod is asked for the result every few seconds and the audio is downloaded from it.</p>' : '')
      + (mode === 'mix+split' ? '<p class="hint">Then the mix would be split into drums, bass and other by gp-master in this browser.</p>' : '');
    setStatus('Dry run: request shown below. Turn off Dry run to call ' + (ace ? 'your ACE-Step pod.' : 'Lyria.'));
    console.info('[Randomash dry run]', calls);
  }

  function startResult(run, fromHistory) {
    const card = $('resultCard');
    card.hidden = false;
    $('resultTitle').textContent = run.genreNames.join(' + ') || 'Result';
    $('resultMeta').textContent = `seed ${run.seed} · ${run.model}` + (run.engine === 'ace' ? ` · ACE-Step ${clock(run.durationSec)}` : run.engine === 'flash' ? ` · Flash ${clock(run.durationSec)}` : '');
    $('result').innerHTML = `<div class="meta"></div><div class="clips"></div>`;
    return { card, clips: $('result').querySelector('.clips'), meta: $('result').querySelector('.meta') };
  }

  // ---------- gp-master split ----------
  let splitId = 0, splitWait = null;
  function splitFrame() {
    const f = $('splitFrame');
    if (!f.src) f.src = 'split.html' + (qs.get('gpm') ? '?gpm=' + encodeURIComponent(qs.get('gpm')) : '');
    return new Promise(res => { if (f.dataset.loaded) res(f); else f.addEventListener('load', () => { f.dataset.loaded = 1; res(f); }, { once: true }); });
  }
  function splitCall(msg, transfer, onStatus) {
    return splitFrame().then(f => new Promise((res, rej) => {
      const id = ++splitId;
      const h = e => {
        if (e.origin !== location.origin || e.source !== f.contentWindow) return;
        const m = e.data || {};
        if (msg.type === 'ping' && m.type === 'pong') { removeEventListener('message', h); res(m); return; }
        if (m.id !== id) return;
        if (m.type === 'status' && onStatus) onStatus(m.text);
        else if (m.type === 'progress' && onStatus) onStatus(`Splitting ${m.stem}: ${m.done} of ${m.total} chunks…`);
        else if (m.type === 'done') { removeEventListener('message', h); splitWait = null; res(m); }
        else if (m.type === 'error') { removeEventListener('message', h); splitWait = null; rej(new Error(m.message)); }
      };
      addEventListener('message', h);
      splitWait = { rej, h };
      f.contentWindow.postMessage(Object.assign({ id }, msg), location.origin, transfer || []);
    }));
  }
  function splitCancel() {
    if (!splitWait) return;
    $('splitFrame').contentWindow.postMessage({ type: 'cancel' }, location.origin);
  }
  async function pingSplitter() {
    try {
      const p = await splitCall({ type: 'ping' });
      if (!p.ok) setStatus('gp-master splitter not available: ' + p.message, 'err');
      else setStatus('gp-master splitter found at ' + p.base);
    } catch (e) { setStatus('gp-master splitter not available: ' + e.message, 'err'); }
  }

  async function splitRun(run, out) {
    const mixFile = run.files.find(f => f.role === 'mix');
    if (!mixFile) return;
    const p = await splitCall({ type: 'ping' });
    if (!p.ok) { setStatus('Mix saved, but the gp-master splitter is not available: ' + p.message, 'err'); return; }
    setStatus('Decoding the mix for splitting…', 'busy');
    const blob = await Store.getAudio(run.id, 'mix');
    const SR = 44100;  // the MDX-Net models expect 44.1 kHz
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR });
    let buf;
    try { buf = await ctx.decodeAudioData(await blob.arrayBuffer()); } finally { ctx.close(); }
    const L = buf.getChannelData(0).slice(), R = (buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0)).slice();
    // With vocals on, gp-master's vocal model runs too (about 67 MB more to download the first time).
    const want = run.vocals ? ['vocals', 'drums', 'bass', 'other'] : ['drums', 'bass', 'other'];
    const r = await splitCall({ type: 'split', mix: [L, R], sampleRate: SR, stems: want }, [L.buffer, R.buffer], t => setStatus('gp-master: ' + t, 'busy'));
    const labels = { vocals: 'Vocals (gp-master split)', drums: 'Drums (gp-master split)', bass: 'Bass (gp-master split)', other: 'Other: chords and melody (gp-master split)' };
    for (const k of want) {
      if (!r.result[k]) continue;
      const wav = encodeWav(r.result[k], r.sampleRate || SR);
      await addFile(run, { role: 'split-' + k, label: labels[k], prompt: '' }, wav, 'audio/wav', out);
    }
  }

  function encodeWav(ch, sr) {
    const n = ch[0].length, nc = ch.length, buf = new ArrayBuffer(44 + n * nc * 2), v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * nc * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true); v.setUint32(24, sr, true);
    v.setUint32(28, sr * nc * 2, true); v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * nc * 2, true);
    let o = 44;
    for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) { const x = Math.max(-1, Math.min(1, ch[c][i])); v.setInt16(o, x < 0 ? x * 32768 : x * 32767, true); o += 2; }
    return new Blob([buf], { type: 'audio/wav' });
  }

  // ---------- player with waveform and trim ----------
  /* Click the waveform to seek; drag across it to select a region. The Trim panel snaps the region
     to beats or bars at the run's tempo (assuming the track starts on a downbeat), loops it
     seamlessly through Web Audio, and saves it as a WAV added to the run. */
  let actx = null, playing = null, looping = null;

  /* Measured tempo, beat grid, key and loudness (analyze.js), in a worker so the page stays responsive;
     on the main thread if workers aren't available. One clip at a time. */
  let anWorker = null, anSeq = 0, anChain = Promise.resolve();
  const anWaiting = new Map();
  function analyzeAudio(buf, what, opts) {
    const channels = []; for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) channels.push(buf.getChannelData(c).slice());
    const job = () => new Promise(resolve => {
      try {
        if (!anWorker && typeof Worker === 'function') { anWorker = new Worker('analyze.js'); anWorker.onmessage = e => { const r = anWaiting.get(e.data.id); if (r) { anWaiting.delete(e.data.id); r(e.data.error ? null : e.data.out); } }; anWorker.onerror = () => { for (const r of anWaiting.values()) r(null); anWaiting.clear(); anWorker = false; }; }
        if (anWorker) { const id = ++anSeq; anWaiting.set(id, resolve); anWorker.postMessage({ id, channels, sr: buf.sampleRate, what, opts }, channels.map(c => c.buffer)); return; }
      } catch (_) { anWorker = false; }
      setTimeout(() => { try { const out = {}; for (const w of what) out[w] = Analyze[w](channels, buf.sampleRate, opts); resolve(out); } catch (_) { resolve(null); } }, 0);
    });
    const p = anChain.then(job); anChain = p.catch(() => {}); return p;
  }
  const fmtBpm = b => (Math.round(b * 10) / 10).toString();
  /* The measured line under a player: tempo against the run's, key against the asked key, for stems the part that has one. */
  function measuredLine(m, run, role) {
    const parts = [], sl = (run && run.sliders) || {}, asked = sl.tempo;
    const t = m.tempo;
    if (!t || !t.bpm || t.confidence < 0.08) parts.push({ text: 'no steady beat found' });
    else {
      const mt = Analyze.tempoMatch(t.bpm, asked);
      let text = fmtBpm(t.bpm) + ' BPM', warn = false;
      if (mt && mt.kind === 'same') text += ' (asked ' + asked + ')';
      else if (mt && (mt.kind === 'double' || mt.kind === 'half')) text += ' (' + (mt.kind === 'double' ? 'double' : 'half') + ' time of the asked ' + asked + ')';
      else if (mt) { text += ' (asked ' + asked + ')'; warn = true; }
      text += ' · first downbeat ' + t.downbeat.toFixed(2) + ' s';
      parts.push({ text, warn });
    }
    const k = m.key;
    if (k && !/drum/.test(role)) {
      if (!k.clear) parts.push({ text: 'key unclear' });
      else {
        const mk = Analyze.keyMatch(k, { root: sl.root, key: sl.key });
        const asked = sl.root ? Mix.keyLabel(sl.key, sl.root, sl.mode) : (sl.key === 'major' || sl.key === 'minor' ? 'a ' + sl.key + ' key' : '');
        parts.push({ text: k.label + (mk && asked ? (mk.kind === 'same' ? ' (asked ' + asked + ')' : mk.kind === 'relative' ? ' (relative of the asked ' + asked + ')' : ' (asked ' + asked + ')') : ''), warn: !!(mk && mk.kind === 'differs') });
      }
    }
    const L = m.loudness;
    if (L && L.lufs !== null) {
      const tp = L.truePeakDb, over = tp > 0.05;
      parts.push({ text: L.lufs.toFixed(1) + ' LUFS' });
      parts.push({ text: 'peak ' + (isFinite(tp) ? tp.toFixed(1) : '–') + ' dBTP' + (over ? ' (over 0, may distort when converted)' : ''), warn: over });
      if (L.clipped) parts.push({ text: L.clipped.toLocaleString() + ' clipped sample' + (L.clipped === 1 ? '' : 's'), warn: true });
    }
    return parts;
  }
  const ac = () => (actx = actx || new (window.AudioContext || window.webkitAudioContext)());
  function stopLoop() { if (looping) { try { looping.src.stop(); } catch (_) {} looping.done(); looping = null; } }

  function player(blob, f, run) {
    const url = URL.createObjectURL(blob);
    const askedBpm = run && run.sliders && run.sliders.tempo;
    // Snapping grid: the run's tempo from 0:00, until the measured beat grid arrives (then its tempo and first downbeat).
    const grid = { bpm: askedBpm, origin: 0, measured: false };
    let bpm = askedBpm;
    const el = document.createElement('div');
    el.className = 'player';
    el.innerHTML = `
      <div class="ttl">${esc(f.label)} <small>${esc(f.role)} · ${(f.bytes / 1024 / 1024).toFixed(2)} MB${f.savedToFolder ? ' · saved to folder' : ''}</small></div>
      <button type="button" class="pp" aria-label="Play ${esc(f.label)}">▶</button>
      <canvas tabindex="0" role="slider" aria-label="Playback position"
        aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-valuetext="0 seconds"></canvas>
      <span class="tm">0:00 / –:––</span>
      <div class="dl"><a href="${url}" download="${esc(f.file)}" title="${esc(f.file)}">Download ${esc((f.file.split('.').pop() || 'audio').toUpperCase())}</a>
        <button type="button" class="link" data-trim aria-expanded="false">✂ Trim</button><button type="button" class="info" data-info="trim"></button>
        ${f.prompt ? '<span class="hint" style="margin:0" title="' + esc(f.prompt) + '">prompt ▸ hover</span>' : ''}</div>
      <div class="meas hint" data-meas aria-live="polite">Measuring tempo and key…</div>
      <div class="trim" hidden>
        <div class="row">
          <label>Start <input type="number" data-a min="0" step="0.01"> s</label>
          <label>End <input type="number" data-b min="0" step="0.01"> s</label>
          <label>Snap <select data-snap>
            <option value="bar"${bpm ? ' selected' : ''}>to bars</option><option value="beat">to beats</option><option value="off"${bpm ? '' : ' selected'}>off</option>
          </select></label>
        </div>
        <div class="row">
          <span class="len" data-len></span><span class="spacer"></span>
          <label class="hint" style="margin:0" title="Turns the saved cut up or down to −14 LUFS, but never so far that its true peak goes over −1 dBTP, so saved stems and trims sit at the same level when you layer them"><input type="checkbox" data-norm> Match loudness (−14 LUFS)</label>
          <label class="hint" style="margin:0" title="Crossfades the last 24 ms into the audio just before the start, so the loop wraps without a click and the downbeat stays clean"><input type="checkbox" data-seam checked> Seamless loop</label>
          <button type="button" class="ghost small" data-loop>▶ Loop region</button>
          <button type="button" class="small" data-save>Save trimmed WAV</button>
        </div>
        <p class="hint"><span data-gridnote>Drag across the waveform to pick a region.${bpm ? ` Beats and bars use ${bpm} BPM and assume the track starts on a downbeat, so check by ear.` : ''}</span> Trimming happens in your browser and costs nothing.</p>
      </div>`;
    const audio = new Audio(url); audio.preload = 'metadata';
    const q = s => el.querySelector(s);
    const btn = q('.pp'), cv = q('canvas'), tm = q('.tm'), panel = q('.trim'), inA = q('[data-a]'), inB = q('[data-b]'), snapSel = q('[data-snap]');
    let peaks = null, decoded = null, sel = null;
    const dur = () => decoded ? decoded.duration : (isFinite(audio.duration) ? audio.duration : 0);
    const fmt = s => isFinite(s) ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '–:––';
    const unit = () => { const m = snapSel.value; return !grid.bpm || m === 'off' ? 0 : (60 / grid.bpm) * (m === 'bar' ? 4 : 1); };
    const snap = t => { const u = unit(); return u ? grid.origin + Math.round((t - grid.origin) / u) * u : t; };
    function setSel(a, b, doSnap) {
      const D = dur(); if (!D) return;
      if (b < a) [a, b] = [b, a];
      if (doSnap !== false) { a = snap(a); b = snap(b); }
      const u = unit() || 0.05;
      a = Math.max(0, Math.min(a, D)); b = Math.max(0, Math.min(b, D));
      if (b - a < u - 1e-6) b = Math.min(D, a + u);
      if (b - a < 0.05) return;
      sel = [a, b];
      inA.value = a.toFixed(2); inB.value = b.toFixed(2);
      const secs = b - a, u2 = bpm ? 60 / bpm : 0;
      q('[data-len]').textContent = `${secs.toFixed(2)} s` + (u2 ? ` · ${+(secs / u2 / 4).toFixed(2)} bars (${+(secs / u2).toFixed(1)} beats)` : '');
      if (looping && looping.owner === el) startLoop();
      draw();
    }
    function openTrim(open) {
      panel.hidden = !open; q('[data-trim]').setAttribute('aria-expanded', open);
      if (open && !sel) { const u = unit() ? (60 / grid.bpm) * 4 : 0; const a = grid.measured ? grid.firstDownbeat : 0; setSel(a, u ? a + u * 4 : Math.min(8, dur())); }
      if (!open && looping && looping.owner === el) stopLoop();
      draw();
    }

    function draw() {
      const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
      if (!w) return;
      if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      const g = cv.getContext('2d'), cs = getComputedStyle(document.documentElement), D = dur();
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
      if (sel && D && !panel.hidden) {
        g.fillStyle = cs.getPropertyValue('--soft');
        g.fillRect(sel[0] / D * w, 0, (sel[1] - sel[0]) / D * w, h);
      }
      const prog = audio.duration ? audio.currentTime / audio.duration : 0;
      const bars = Math.max(20, Math.floor(w / 3));
      for (let i = 0; i < bars; i++) {
        const a = peaks ? peaks[Math.floor(i / bars * peaks.length)] : 0.08;
        const bh = Math.max(2, a * (h - 4));
        g.fillStyle = (i / bars) < prog ? cs.getPropertyValue('--waveOn') : cs.getPropertyValue('--wave');
        g.fillRect(i * 3, (h - bh) / 2, 2, bh);
      }
      if (sel && D && !panel.hidden) {
        g.fillStyle = cs.getPropertyValue('--ac');
        for (const t of sel) g.fillRect(Math.min(w - 2, t / D * w), 0, 2, h);
      }
    }
    const tick = () => { draw(); tm.textContent = fmt(audio.currentTime) + ' / ' + fmt(audio.duration); if (!audio.paused) requestAnimationFrame(tick); };
    const updatePosition = () => {
      const percent = audio.duration ? Math.round(audio.currentTime / audio.duration * 100) : 0;
      cv.setAttribute('aria-valuenow', percent);
      cv.setAttribute('aria-valuetext', fmt(audio.currentTime));
    };
    audio.addEventListener('loadedmetadata', () => { tick(); updatePosition(); });
    audio.addEventListener('timeupdate', updatePosition);
    cv.addEventListener('keydown', e => {
      if (!Number.isFinite(audio.duration)) return;
      const step = audio.duration / 20;
      const target = {
        ArrowLeft: audio.currentTime - step, ArrowDown: audio.currentTime - step,
        ArrowRight: audio.currentTime + step, ArrowUp: audio.currentTime + step,
        Home: 0, End: audio.duration
      }[e.key];
      if (target === undefined) return;
      e.preventDefault();
      audio.currentTime = Math.max(0, Math.min(audio.duration, target));
      tick(); updatePosition();
    });
    audio.addEventListener('ended', () => { btn.textContent = '▶'; tick(); });
    audio.addEventListener('pause', () => { btn.textContent = '▶'; btn.setAttribute('aria-label', 'Play ' + f.label); });
    audio.addEventListener('play', () => { btn.textContent = '❚❚'; btn.setAttribute('aria-label', 'Pause ' + f.label); tick(); });
    btn.onclick = () => {
      if (audio.paused) { stopLoop(); if (playing && playing !== audio) playing.pause(); playing = audio; audio.play(); }
      else audio.pause();
    };

    // click = seek, drag = select a region
    let down = null;
    const tAt = e => { const r = cv.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * dur(); };
    cv.addEventListener('pointerdown', e => { if (!dur()) return; down = { x: e.clientX, t: tAt(e), drag: false }; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', e => {
      if (!down) return;
      if (!down.drag && Math.abs(e.clientX - down.x) > 4) { down.drag = true; if (panel.hidden) openTrim(true); }
      if (down.drag) setSel(down.t, tAt(e));
    });
    cv.addEventListener('pointerup', e => {
      if (!down) return;
      if (!down.drag && audio.duration) { audio.currentTime = tAt(e) / dur() * audio.duration; tick(); }
      down = null;
    });
    q('[data-trim]').onclick = () => openTrim(panel.hidden);
    inA.onchange = () => sel && setSel(+inA.value, sel[1]);
    inB.onchange = () => sel && setSel(sel[0], +inB.value);
    snapSel.onchange = () => sel && setSel(sel[0], sel[1]);
    q('[data-seam]').onchange = () => { if (looping && looping.owner === el) startLoop(); };

    // seamless loop preview through Web Audio
    const loopBtn = q('[data-loop]');
    /* The selected samples, as Save writes them: with Seamless loop, the last 24 ms crossfade into the audio
       just before the start (Analyze.loop); without it, a plain cut with 3 ms raised-cosine edges. */
    function cutChannels() {
      const sr = decoded.sampleRate, s0 = Math.round(sel[0] * sr), s1 = Math.round(sel[1] * sr), n = s1 - s0;
      const src = []; for (let c = 0; c < Math.min(2, decoded.numberOfChannels); c++) src.push(decoded.getChannelData(c));
      if (q('[data-seam]').checked) return Analyze.loop(src, sr, s0, s1, 0.024).channels;
      const fade = Math.min(Math.round(sr * 0.003), n >> 2);
      return src.map(d => { const x = d.slice(s0, s1); for (let i = 0; i < fade; i++) { const g = 0.5 - 0.5 * Math.cos(Math.PI * (i + 0.5) / fade); x[i] *= g; x[n - 1 - i] *= g; } return x; });
    }
    function startLoop() {
      if (!decoded || !sel) return;
      stopLoop(); if (playing) playing.pause();
      // loop exactly what Save would write, so the preview has the same seam as the file
      const ch = cutChannels(), buf = ac().createBuffer(ch.length, ch[0].length, decoded.sampleRate);
      ch.forEach((x, c) => buf.copyToChannel(x, c));
      const src = ac().createBufferSource();
      src.buffer = buf; src.loop = true;
      src.connect(ac().destination); ac().resume(); src.start(0);
      looping = { src, owner: el, done: () => { loopBtn.textContent = '▶ Loop region'; } };
      loopBtn.textContent = '■ Stop loop';
    }
    loopBtn.onclick = () => (looping && looping.owner === el ? stopLoop() : startLoop());

    q('[data-save]').onclick = async () => {
      if (!decoded || !sel) return;
      const sr = decoded.sampleRate, ch = cutChannels();
      let gainNote = '';
      if (q('[data-norm]').checked) {
        const g = Analyze.matchGain(Analyze.loudness(ch, sr), -14, -1);
        if (g && isFinite(g)) { const k = Math.pow(10, g / 20); for (const x of ch) for (let i = 0; i < x.length; i++) x[i] *= k; gainNote = ` · ${g >= 0 ? '+' : ''}${g.toFixed(1)} dB`; }
      }
      const wav = encodeWav(ch, sr);
      const tag = `${sel[0].toFixed(2)}-${sel[1].toFixed(2)}s`;
      const tr = { role: f.role + '-trim-' + tag.replace(/\./g, '_'), label: `${f.label} · trim ${tag}${bpm && unit() ? ` (${q('[data-len]').textContent.split('·')[1].trim()})` : ''}${gainNote}`, prompt: '' };
      const saved = run && await Store.getRun(run.id);
      if (!saved) { downloadBlob(wav, (f.file || 'clip').replace(/\.\w+$/, '') + '_trim_' + tag + '.wav'); setStatus('Trim downloaded.'); return; }
      await addFile(saved, tr, wav, 'audio/wav', { clips: el.parentNode, after: el });
      await Store.putRun(saved);
      if (run.files !== saved.files) run.files = saved.files;
      setStatus(`Trimmed ${tag} saved to this run${Store.folderName() ? ' and the output folder' : ''}. Trimming is free.`);
      renderHistory();
    };

    new ResizeObserver(draw).observe(cv);
    // decode for the waveform, trimming and loop preview (failure just leaves a flat bar)
    blob.arrayBuffer().then(ab => ac().decodeAudioData(ab)).then(b => {
      decoded = b;
      const d = b.getChannelData(0), N = 600, step = Math.max(1, Math.floor(d.length / N)), p = new Float32Array(N);
      let mx = 0;
      for (let i = 0; i < N; i++) { let m = 0; for (let j = i * step, e = Math.min(d.length, j + step); j < e; j += 4) { const a = Math.abs(d[j]); if (a > m) m = a; } p[i] = m; if (m > mx) mx = m; }
      peaks = p.map(x => mx ? x / mx : 0); draw();
      return analyzeAudio(b, ['tempo', 'key', 'loudness'], { near: askedBpm }).then(m => {
        const box = q('[data-meas]');
        if (!m) { box.textContent = 'Could not measure this clip.'; return; }
        box.textContent = 'Measured: ';
        measuredLine(m, run, f.role).forEach((p, i) => { if (i) box.append(' · '); const s = document.createElement('span'); s.textContent = p.text; if (p.warn) s.className = 'warn'; box.append(s); });
        const t = m.tempo;
        if (t && t.bpm && t.confidence >= 0.08) {
          // snap to the measured grid: its tempo (in the asked octave) and its first downbeat
          const mt = Analyze.tempoMatch(t.bpm, askedBpm);
          grid.bpm = mt && (mt.kind === 'double' || mt.kind === 'half') ? mt.bpmInAskedOctave : t.bpm;
          const bar = 240 / grid.bpm; grid.origin = t.downbeat - Math.floor(t.downbeat / bar) * bar; grid.firstDownbeat = t.downbeat; grid.measured = true; bpm = grid.bpm;
          q('[data-gridnote]').textContent = `Drag across the waveform to pick a region. Beats and bars follow the measured beat grid: ${fmtBpm(grid.bpm)} BPM, first downbeat at ${t.downbeat.toFixed(2)} s. Check by ear.`;
          if (snapSel.value === 'off' && !askedBpm) snapSel.value = 'bar';
          if (sel) setSel(sel[0], sel[1]);
        }
      });
    }).catch(() => { q('[data-trim]').hidden = true; const box = q('[data-meas]'); if (box) box.textContent = ''; });
    return el;
  }

  /* Song spec for a Suno loop (GP Song Tools format): request sound, instrumental, the prompt as its
     Sound section. Built in this browser and downloaded; nothing is sent or stored. */
  function downloadSpec() {
    if (!S.genres.length) return;
    // The Suno spec always uses the Lyria-style sentence, never the ACE-Step tags.
    const text = Mix.soundSpec(IDX, ps(), isAce() ? Mix.composePrompt(IDX, ps()) : $('prompt').value.trim());
    downloadBlob(new Blob([text], { type: 'text/markdown' }), runSlug() + '-loop.songspec.md');
    const bands = Mix.bandList(S.bands);
    setStatus('Song spec downloaded: an instrumental loop for Suno' + (bands.length ? ', in the style of ' + bands.join(' + ') : '') + '. Hand it to Spec to Suno or Claude.');
  }

  /* Songs like this mix: Gemini names songs that already blend the genres (seeds), MusicAtlas finds
     released songs near each, merged so songs found from several seeds come first. Previews are
     Spotify's or YouTube's own players, created only when Preview is clicked. */
  let simCtl = null;
  async function findSimilar() {
    if (!S.genres.length || simCtl) return;
    simCtl = new AbortController();
    const signal = simCtl.signal;
    $('simGo').disabled = true; $('simCancel').hidden = false; $('simList').innerHTML = ''; $('simSeeds').innerHTML = ''; $('simCredit').hidden = true;
    const mix = { genres: S.genres.map(id => IDX.byId[id].name), mood: S.mood, tempo: S.tempo, keyText: Mix.keyLabel(S.key, S.root, S.mode), vocals: vocalsOn() };
    const notes = [];
    try {
      // 1. ListenBrainz: songs tagged with every chosen genre (no key needed).
      setStatus('ListenBrainz: songs tagged ' + mix.genres.join(' + ') + '…', 'busy', 'simStatus');
      let lb = [];
      try { lb = await Similar.searchListenBrainz({ genres: mix.genres, signal }); }
      catch (e) { if (signal.aborted) throw e; notes.push('ListenBrainz: ' + (e.message || e)); }
      renderSimilar(Similar.combine([], lb), []);
      // 2. Gemini seed songs, then MusicAtlas near each (needs the Gemini key).
      let results = [], atlas = [];
      if (!apiKey) notes.push('Add your Gemini API key under Settings to also get MusicAtlas matches from Gemini’s seed songs.');
      else {
        try {
          setStatus('Asking Gemini for songs that blend ' + mix.genres.join(' + ') + '…', 'busy', 'simStatus');
          const { seeds } = await Similar.askSeeds({ key: apiKey, mix, signal });
          renderSeeds(seeds.map(seed => ({ seed })));
          results = await Similar.searchAll({ seeds, signal,
            onProgress: (i, n, sd) => setStatus(`MusicAtlas: songs near “${sd.track}” by ${sd.artist} (${i + 1} of ${n})…`, 'busy', 'simStatus') });
          renderSeeds(results);
          atlas = Similar.merge(results);
          const failed = results.filter(r => r.error).length;
          if (failed === results.length) notes.push('MusicAtlas couldn’t be searched: ' + results[0].error);
        } catch (e) { if (signal.aborted) throw e; notes.push((e && e.message) || String(e)); }
      }
      const list = Similar.combine(atlas, lb);
      renderSimilar(list, results);
      const both = list.filter(e => e.lb && e.seeds.length).length;
      setStatus((list.length
        ? `${list.length} songs: ${atlas.length} from MusicAtlas, ${lb.length} tagged on ListenBrainz${both ? `, ${both} found by both (listed first)` : ''}.`
        : 'Nothing found for this mix yet. Try fewer or more common genres, or try again in a minute.')
        + (notes.length ? ' ' + notes.join(' ') : ''), list.length ? null : 'err', 'simStatus');
    } catch (e) {
      setStatus(signal.aborted ? 'Cancelled.' : (e && e.message) || String(e), signal.aborted ? null : 'err', 'simStatus');
    } finally {
      simCtl = null; $('simCancel').hidden = true; $('simGo').disabled = !S.genres.length;
    }
  }
  function renderSeeds(results) {
    $('simSeeds').innerHTML = '<p class="hint">Seed songs from Gemini (not listed below):</p><ul class="simseeds">' + results.map(r => {
      const bad = r.error || r.note;
      return `<li class="${bad ? 'bad' : ''}"${bad ? ` title="${esc(r.error || r.note)}"` : ''}>${esc(r.seed.artist)} – ${esc(r.seed.track)}${r.matches ? ` · ${r.error ? 'error' : r.matches.length + ' found'}` : ''}</li>`;
    }).join('') + '</ul>';
  }
  function renderSimilar(list, results) {
    $('simList').innerHTML = list.map((e, i) => {
      const m = e.match, L = Similar.links(m);
      const why = [];
      if (e.seeds.length) why.push(e.seeds.length > 1 ? `near ${e.seeds.length} seed songs` : `near ${results[e.seeds[0]].seed.track}`);
      if (e.lb) why.push('tagged ' + e.lb.lbTags.join(' + ') + (e.lb.lbSource === 'recording' ? '' : e.lb.lbSource === 'artist' ? ' (artist)' : ' (album)'));
      const src = e.lb && e.seeds.length ? 'both' : e.lb ? 'ListenBrainz' : 'MusicAtlas';
      return `<li data-i="${i}"><div class="simrow"><span class="simname"><b>${esc(m.title || '?')}</b> · ${esc(m.artist || '?')} <span class="simmeta">· ${esc(why.join(' · '))}</span> <span class="badge src${src === 'both' ? ' both' : ''}">${esc(src)}</span></span>`
        + (L.embed ? `<button class="ghost small" type="button" data-preview="${i}" aria-expanded="false">Preview</button>` : '')
        + L.open.map(o => `<a href="${esc(o.href)}" target="_blank" rel="noopener">${esc(o.label)}</a>`).join(' ')
        + ` <a href="${esc(L.blueprint)}" target="_blank" rel="noopener" title="Open GP Blueprint with this song filled in, to build a Suno and Mozart AI kit from it">Blueprint</a>` + '</div></li>';
    }).join('');
    $('simList')._items = list;
    $('simCredit').hidden = !list.some(e => e.lb);
  }
  function togglePreview(btn) {
    const li = btn.closest('li'), open = li.querySelector('iframe');
    document.querySelectorAll('#simList iframe').forEach(f => { f.closest('li').querySelector('[data-preview]').setAttribute('aria-expanded', 'false'); f.closest('li').querySelector('[data-preview]').textContent = 'Preview'; f.remove(); });
    if (open) return;
    const m = $('simList')._items[+btn.dataset.preview].match, emb = Similar.links(m).embed;
    const f = document.createElement('iframe');
    f.src = emb.src; f.title = `Preview: ${m.title} by ${m.artist}`; f.loading = 'lazy';
    f.allow = 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture';
    if (emb.kind === 'spotify') f.height = 80; else f.className = 'yt';
    li.appendChild(f); btn.setAttribute('aria-expanded', 'true'); btn.textContent = 'Close preview';
  }

  function downloadBlob(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ---------- history ----------
  /* History groups: an edited song's versions sit under the original (v1). Runs share a group by `rootRun` (the
     original's id); the original comes first, then versions by number. If the original was deleted, the lowest
     surviving version heads the group. Groups are ordered by their head's time, newest first. */
  function groupRuns(runs) {
    const m = new Map();
    for (const r of runs) { const k = r.rootRun || r.id; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
    const groups = [...m.entries()].map(([k, mem]) => mem.sort((a, b) =>
      (a.id === k ? -1 : b.id === k ? 1 : 0) || (a.version || 1) - (b.version || 1) || a.timestamp.localeCompare(b.timestamp)));
    return groups.sort((a, b) => b[0].timestamp.localeCompare(a[0].timestamp));
  }
  const editLabel = r => 'edit: ' + (r.editPrompt || '').replace(/\s+/g, ' ').trim().slice(0, 60) + ((r.editPrompt || '').trim().length > 60 ? '…' : '');
  function historyItem(r, kids) {
    const when = new Date(r.timestamp), sl = r.sliders || {}, files = (r.files || []).length, es = editState(r);
    const isEdit = !!r.editOf, hasKids = kids.length > 0;
    const vtag = isEdit || hasKids ? `<span class="vtag">v${r.version || 1}</span>` : '';
    const head = isEdit ? esc(editLabel(r)) : esc((r.genreNames || r.genres || []).join(' + '));
    return `<li class="hrun${r.id === currentRunId ? ' cur' : ''}" data-id="${esc(r.id)}">
        <div class="h1">
          <button type="button" class="star${r.starred ? ' on' : ''}" data-act="star" aria-pressed="${!!r.starred}" aria-label="Star">${r.starred ? '★' : '☆'}</button>
          <button type="button" class="main" data-act="restore" title="Restore these genres and settings">
            <span class="gn">${vtag}${head}</span>
            <span class="meta">${when.toLocaleDateString()} ${when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${esc(sl.mood || '')} · ${sl.tempo || '?'} BPM${(() => { const k = Mix.keyLabel(sl.key, sl.root, sl.mode); return k ? ' · ' + esc(k) : ''; })()} · ${r.engine === 'flash' ? 'Flash · ' + clock(r.durationSec || 0) + (r.vocals ? ' · vocals' : '') : r.engine === 'ace' ? 'ACE-Step · ' + clock(r.durationSec || 0) + (r.lora && r.lora.on ? ' · LoRA ' + esc(r.lora.name) + ' ' + (+r.lora.scale).toFixed(2) : '') :(r.length === 'song4' ? 'Lyria 4 song' : r.length === 'full' ? 'song' : 'clip') + (r.vocals ? ' · vocals' : '')} ·${esc(r.mode || 'mix')} · seed ${r.seed}${r.seedSent === false ? ' (not sent)' : ''}</span>
          </button>
        </div>
        ${hasKids ? `<p class="vnote">${isEdit ? 'The original was deleted. ' : ''}${kids.length + 1} versions of this song. <button type="button" class="info" data-info="editVersions"></button></p>` : ''}
        <div class="row" style="margin-top:4px">
          <span class="rate" role="group" aria-label="Rating">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-act="rate" data-n="${n}" class="${n <= (r.rating || 0) ? 'on' : ''}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}</span>
          ${es ? `<button type="button" class="ghost small" data-act="edit"${es.ok ? '' : ' disabled'}${es.ok ? '' : ` title="${esc(es.reason)}"`}>Edit</button><button type="button" class="info" data-info="editBtn"></button>` : ''}
          <span class="spacer"></span><span class="meta hint" style="margin:0">${files} file${files === 1 ? '' : 's'}</span>
        </div>
        ${es && !es.ok ? `<p class="vnote">${esc(es.reason)}</p>` : ''}
        <details><summary>Clips, prompt and notes</summary>
          <div class="clips" data-clips></div>
          <p class="ptxt">${esc(isEdit ? 'Edit instruction: ' + r.editPrompt : r.prompt || '')}</p>
          <textarea rows="2" data-act="notes" placeholder="Notes">${esc(r.notes || '')}</textarea>
          <div class="acts"><button type="button" class="ghost small" data-act="restore">Restore</button><button type="button" class="ghost small" data-act="delete">Delete</button></div>
        </details>
        ${hasKids ? `<ol class="versions">${kids.map(k => historyItem(k, [])).join('')}</ol>` : ''}
      </li>`;
  }
  async function renderHistory() {
    let runs = [];
    try { runs = await Store.allRuns(); } catch (e) { $('histEmpty').textContent = 'History is unavailable in this browser mode: ' + e.message; return; }
    let groups = groupRuns(runs);
    if ($('starOnly').checked) groups = groups.filter(g => g.some(r => r.starred));
    $('histEmpty').hidden = groups.length > 0;
    $('history').innerHTML = groups.map(g => historyItem(g[0], g.slice(1))).join('');
  }

  async function updateRun(id, fn) { const r = await Store.getRun(id); if (!r) return; fn(r); await Store.putRun(r); return r; }

  async function onHistoryClick(e) {
    const b = e.target.closest('[data-act]'), li = e.target.closest('.hrun');
    if (!b || !li || b.tagName === 'TEXTAREA') return;
    const id = li.dataset.id, act = b.dataset.act;
    if (act === 'star') { await updateRun(id, r => r.starred = !r.starred); renderHistory(); }
    else if (act === 'rate') { const n = +b.dataset.n; await updateRun(id, r => r.rating = r.rating === n ? 0 : n); renderHistory(); }
    else if (act === 'edit') openEdit(id);
    else if (act === 'restore') restoreRun(await Store.getRun(id));
    else if (act === 'delete') { if (confirm('Delete this run and its clips from this browser? Files already written to your output folder are kept.')) { await Store.deleteRun(id); renderHistory(); } }
  }
  async function onHistoryChange(e) {
    if (e.target.dataset.act !== 'notes') return;
    const id = e.target.closest('.hrun').dataset.id, v = e.target.value;
    await updateRun(id, r => r.notes = v);
  }
  async function onHistoryToggle(e) {
    const d = e.target;
    if (d.tagName !== 'DETAILS' || !d.open || d.dataset.loaded) return;
    d.dataset.loaded = 1;
    const run = await Store.getRun(d.closest('.hrun').dataset.id), box = d.querySelector('[data-clips]');
    for (const f of run.files || []) {
      const blob = await Store.getAudio(run.id, f.role);
      if (blob) box.appendChild(player(blob, f, run));
      else box.insertAdjacentHTML('beforeend', `<p class="hint">${esc(f.label)}: audio not stored in this browser (${esc(f.path)})</p>`);
    }
    if (!(run.files || []).length) box.innerHTML = '<p class="hint">No clips.</p>';
  }

  function restoreRun(r) {
    if (!r) return;
    S.genres = (r.genres || []).filter(id => IDX.byId[id]);
    stopHeard(true); heard.key = genreKey(S.genres);                 // a run picked on purpose: no random "Heard before" clip
    const sl = r.sliders || {};
    if (Number.isFinite(sl.tempo)) S.tempo = sl.tempo;
    if (Number.isFinite(sl.energy)) S.energy = sl.energy;
    if (Mix.MOODS.includes(sl.mood)) S.mood = sl.mood;
    if (Mix.KEY_FEELS[sl.key]) S.key = sl.key;
    S.root = Mix.KEY_ROOTS.some(x => x.id === sl.root) ? sl.root : '';   // older runs had no root: Lyria chose
    S.mode = Mix.MODES.some(x => x.id === sl.mode) ? sl.mode : '';
    if (sl.arrangement in Mix.ARRANGEMENTS) S.arrangement = sl.arrangement;
    S.seed = r.seed | 0; S.seedRandom = false;
    S.stems = r.mode === 'stems' || r.mode === 'mix+split'; S.split = r.mode === 'mix+split';
    S.engine = r.engine === 'ace' || r.engine === 'flash' ? r.engine : 'lyria';   // runs from before ACE-Step were Lyria
    if (S.engine === 'flash') {
      if (Number.isFinite(r.durationSec)) S.flashSeconds = flashSecs(r.durationSec);
      S.vocals = r.vocals === true;
      if (S.vocals && typeof r.lyrics === 'string') S.flashLyrics = r.lyrics.slice(0, Flash.FLASH.TEXT_MAX);
    }
    else if (S.engine === 'ace') {
      if (Number.isFinite(r.durationSec)) S.aceSeconds = aceSecs(r.durationSec);
      // The switch is set from the run; it goes to the pod on the next Generate. Runs from before the switch were off.
      S.loraOn = !!(r.lora && r.lora.on);
      if (r.lora && r.lora.on && Number.isFinite(+r.lora.scale)) S.loraScale = Math.max(0, Math.min(1, +r.lora.scale));
      applyLoraControls();
    }
    else {
      S.length = Lyria.LYRIA.LENGTHS[r.length] ? r.length : 'clip';   // runs from before the option were clips
      S.vocals = r.vocals === true;                                    // older runs were all instrumental
    }
    S.promptEdited = !!r.promptEdited && r.prompt !== composed();
    if (S.promptEdited) S.prompt = r.prompt;
    tempoTouched = true; currentRunId = r.id;
    applyStateToControls(); renderAll(); renderHistory();
    setStatus(`Restored ${r.genreNames ? r.genreNames.join(' + ') : 'run'} with seed ${r.seed} locked. Tweak and generate again.`);
    document.querySelector('.mixbar').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    if (r.editOf) showRunInResult(r);                                 // an edited version: select it (its player and Edit button), no auto-play
  }

  // ---------- Lyria 4 edit ----------
  /* An edit is a new Lyria 4 request that points at an earlier song (previous_interaction_id) and says what to change;
     Lyria keeps the rest. Each edit is its own run: `editOf` (the run it came from), `rootRun` (the original's id),
     `version` (original = 1, next free number in the group) and `editPrompt` (the instruction). Google keeps an
     interaction 55 days, counted from that version's own time. $0.10 per edit, charged on success like any Lyria run. */
  const edit = { run: null, tpl: '', tplFor: '' };
  const EDIT_UNIT = () => Lyria.LYRIA.LENGTHS.song4.costUsd;
  function editState(r) {
    if (!r || r.engine === 'ace' || r.engine === 'flash' || r.length !== 'song4') return null;   // Lyria 3, ACE-Step and Flash can't be edited
    const days = Lyria.LYRIA.KEEP_DAYS, id = r.lyriaIds && r.lyriaIds.mix;
    if (!id) return { ok: false, reason: `This song has no saved Google id, so it can't be edited. (Google keeps Lyria 4 songs for ${days} days.)` };
    const left = days - (Date.now() - Date.parse(r.timestamp)) / 864e5;
    if (!(left > 0)) return { ok: false, reason: `Google keeps Lyria 4 songs for ${days} days, so this one can no longer be edited.` };
    return { ok: true, left: Math.ceil(left) };
  }
  // The "Edit" button under the current result (a new song, an edit, or a restored version).
  function addEditButton(run) {
    const old = $('result').querySelector('.edbtn'); if (old) old.remove();
    const es = editState(run); if (!es) return;
    const d = document.createElement('div'); d.className = 'edbtn';
    d.innerHTML = `<div class="row"><button type="button" class="ghost small" data-edit-run="${esc(run.id)}"${es.ok ? '' : ' disabled'}>Edit this song${run.version > 1 ? ' (v' + run.version + ')' : ''}</button><button type="button" class="info" data-info="editBtn"></button></div>`
      + (es.ok ? '' : `<p class="hint">${esc(es.reason)}</p>`);
    $('result').appendChild(d);
  }
  // Show a saved run in the result card: its players and Edit button (used when restoring a version and for stems).
  async function showRunInResult(run) {
    const out = startResult(run, true);
    currentRunId = run.id;
    if (run.editOf) $('resultTitle').textContent = run.genreNames.join(' + ') + ' · v' + (run.version || 2);
    for (const f of run.files || []) {
      const blob = await Store.getAudio(run.id, f.role);
      if (blob) out.clips.appendChild(player(blob, f, run));
    }
    if (run.modelText) out.meta.insertAdjacentHTML('beforeend', `<details class="modeltext"><summary>Song plan and model note</summary><div>${esc(run.modelText)}</div></details>`);
    addEditButton(run); renderHistory();
    return out;
  }
  async function openEdit(id) {
    const run = await Store.getRun(id), es = editState(run);
    if (!es || !es.ok) return;
    edit.run = run; edit.tpl = ''; edit.tplFor = '';
    const when = new Date(run.timestamp);
    $('editFor').textContent = `Editing ${(run.genreNames || run.genres || []).join(' + ')} · v${run.version || 1} · made ${when.toLocaleDateString()}. Google keeps it for ${es.left} more day${es.left === 1 ? '' : 's'}. The edit is added to History as the next version, under the original.`;
    const names = Lyria.sectionNames(run.modelText);
    $('editSections').innerHTML = names.map(n => `<button type="button" class="secchip" data-sec="${esc(n)}">${esc(n)}</button>`).join('');
    $('editSections').hidden = $('editSecLine').hidden = !names.length;
    $('editText').value = ''; $('editParams').hidden = $('editTimesRow').hidden = $('editSecsRow').hidden = true;
    $('editOut').innerHTML = ''; setStatus('', null, 'editStatus');
    $('editCard').hidden = false;
    renderEdit();
    $('editCard').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    $('editText').focus({ preventScroll: true });
  }
  function closeEdit() { if (abortCtl && busy) return; $('editCard').hidden = true; edit.run = null; }
  function editSay(text, kind) { setStatus(text, kind); setStatus(text, kind, 'editStatus'); }
  function editStemRoles(run) {
    return Mix.rolesFor({ vocals: run.vocals === true }).filter(r => !(run.files || []).some(f => f.role === r.id));
  }
  function renderEdit() {
    const card = $('editCard');
    if (!card || card.hidden || !edit.run) return;
    const empty = !$('editText').value.trim(), unit = EDIT_UNIT(), left = balLeft();
    $('editSend').disabled = busy || empty;
    $('editNote').textContent = empty ? 'Write what to change (or pick a starter) to enable Send edit.' : '';
    $('editCost').textContent = S.dry ? `Dry run: nothing is sent. A live edit costs ${money(unit)}.`
      : `Cost: ${money(unit)} per edit${left != null ? ` · balance leaves about ${money(left - unit)}` : ''}`;
    $('editCancel').textContent = busy ? 'Cancel' : 'Close';
    card.querySelectorAll('[data-tpl],[data-sec]').forEach(b => b.disabled = busy);
    const roles = editStemRoles(edit.run), n = roles.length;
    $('editStems').disabled = busy || !n;
    $('editStems').textContent = n ? `Stems from this version (${n} × ${money(unit)} = ${money(n * unit)})` : 'Stems from this version';
    $('editStemsNote').textContent = n ? `Isolates ${roles.map(r => r.label.toLowerCase()).join(', ')} from this version, one request each, and adds them to its clips.`
      : 'This version already has all its parts.';
  }
  function templateText(kind) {
    const from = $('editFrom').value.trim() || '0:40', to = $('editTo').value.trim() || '0:55', secs = Math.max(5, Math.min(300, +$('editSecs').value || 30));
    return {
      replace: `Between ${from} and ${to}, replace [the part to change, e.g. the synth lead] with [what should play instead, e.g. a soaring electric guitar solo] while keeping everything before ${from} and after ${to} identical.`,
      extend: `Extend the end of this song by ${secs} seconds with [what should happen, e.g. a stripped-back synth pad bridge that settles into a clean ending], keeping everything before the extension identical.`,
      intro: 'Prepend a 15-second [kind of intro, e.g. atmospheric intro with soft vinyl crackle and solo Rhodes chords] before the current track begins, keeping the rest of the song identical.',
      lyrics: 'Rewrite these lyric lines: "[old line]" becomes "[new line]". Keep the melody and the backing track exactly the same.',
      restyle: 'Restyle the whole song as [new genre or style], keeping the same structure, length and tempo.'
    }[kind];
  }
  function fillTemplate(kind) {
    $('editParams').hidden = kind !== 'replace' && kind !== 'extend';
    $('editTimesRow').hidden = kind !== 'replace'; $('editSecsRow').hidden = kind !== 'extend';
    edit.tpl = templateText(kind); edit.tplFor = kind;
    $('editText').value = edit.tpl; renderEdit();
  }
  // Changing the times or seconds refills the box, but only while it still holds the unedited starter text.
  function refillTemplate() { if (edit.tplFor && $('editText').value === edit.tpl) fillTemplate(edit.tplFor); }
  function insertSection(name) {
    const t = $('editText'), a = t.selectionStart == null ? t.value.length : t.selectionStart, b = t.selectionEnd == null ? a : t.selectionEnd;
    t.value = t.value.slice(0, a) + name + t.value.slice(b);
    t.focus(); t.setSelectionRange(a + name.length, a + name.length); renderEdit();
  }
  // Both live paths (edit, stems) check the same things as Generate: key, balance, folder permission.
  async function editPreflight(cost) {
    if (!apiKey) { editSay('Add your Gemini API key or turn on Dry run to preview the request.', 'err'); openSettings('key'); return false; }
    const left = balLeft();
    if (left != null && left - cost < 0 &&
        !confirm(`This costs about ${money(cost)}, but your estimated prepay balance is ${money(left)}.\n\nIf the balance has really run out, Google will refuse the request. Send anyway?`)) {
      editSay('Not sent. Update the balance under Settings if AI Studio shows more.'); return false;
    }
    if (Store.folderName()) { try { await Store.folderReady(true); } catch (_) {} }
    return true;
  }
  function editDryRun(reqs, hint) {
    $('editOut').innerHTML = reqs.map(q => `<div><b>${esc(q.label)}</b><pre class="reqbox">${esc(`POST ${Lyria.LYRIA.API}interactions\nx-goog-api-key: ••••\n\n${JSON.stringify(Lyria.requestBody4(q.prompt, q.previousId), null, 2)}`)}</pre></div>`).join('')
      + `<p class="hint">${hint} The request answers at once with an interaction id; the page then asks <code>GET interactions/{id}</code> every 5 seconds until it is ready.</p>`;
    editSay('Dry run: request shown below. Turn off Dry run to send it.');
    console.info('[Randomash dry run]', reqs);
  }
  async function sendEdit() {
    if (busy || !edit.run) return;
    const text = $('editText').value.trim();
    if (!text) { renderEdit(); return; }
    const parent = await Store.getRun(edit.run.id), es = editState(parent);
    if (!es || !es.ok) { editSay(es ? es.reason : 'This run can no longer be edited.', 'err'); return; }
    const parentId = parent.lyriaIds.mix, unit = EDIT_UNIT();
    if (S.dry) return editDryRun([{ label: 'Edit', prompt: text, previousId: parentId }], 'Live, this makes a new version of the song; the rest of it is kept.');
    if (!(await editPreflight(unit))) return;
    // Next free version number in this song's group (the original is 1).
    const root = parent.rootRun || parent.id, all = await Store.allRuns();
    const version = Math.max(1, ...all.filter(r => (r.rootRun || r.id) === root).map(r => r.version || 1)) + 1;
    stopHeard(true);
    showRefusal(null); setBusy(true); abortCtl = new AbortController();
    const now = new Date(), id = stamp(now) + '_' + Mix.slug((parent.genreNames || []).join(' ')) + '-v' + version;
    const run = Object.assign({}, parent, {
      id, timestamp: now.toISOString(), prompt: parent.prompt, mode: 'mix', length: 'song4', engine: 'lyria', model: 'lyria-4', seedSent: false,
      files: [], refusals: [], modelText: '', estCostUsd: unit, spentUsd: 0, rating: 0, starred: false, notes: '',
      lyriaIds: {}, editOf: parent.id, rootRun: root, version, editPrompt: text
    });
    editSay(`Sending edit (version ${version}) · est. ${money(unit)} (Lyria 4 takes a few minutes)…`, 'busy');
    try {
      const r = await Lyria.generate({ key: apiKey, prompt: text, length: 'song4', previousId: parentId, signal: abortCtl.signal, onStatus: t => editSay(t, 'busy') });
      run.lyriaIds.mix = r.id; run.spentUsd = unit; balSpend(unit);
      run.modelText = r.text || '';
      currentRunId = id;
      const out = startResult(run, false);
      $('resultTitle').textContent = run.genreNames.join(' + ') + ' · v' + version;
      await addFile(run, { role: 'mix', label: 'Full mix', prompt: text }, new Blob([r.bytes], { type: r.mime }), r.mime, out);
      await Store.putRun(run);
      if (run.modelText) out.meta.insertAdjacentHTML('beforeend', `<details class="modeltext"><summary>Song plan and model note</summary><div>${esc(run.modelText)}</div></details>`);
      addEditButton(run);
      editSay(`Done: version ${version} saved${Store.folderName() ? ' to ' + Store.folderName() + '/output/' + id : ' in this browser'}. It is grouped under the original in History.`);
      edit.run = run; $('editFor').textContent = `Editing ${(run.genreNames || []).join(' + ')} · v${version}. Make another edit from this version, or Close and pick another.`;
      $('editText').value = ''; edit.tplFor = '';
      $('result').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' });
    } catch (e) {
      if (e.refused) { showRefusal('Edit: refused', e.message); editSay(e.message, 'err'); }
      else editSay(e.message || String(e), 'err');
    } finally {
      setBusy(false); abortCtl = null; renderCost(); renderHistory(); renderEdit();
    }
  }
  // "Stems from this version": isolate edits chained to this version's mix, $0.10 each, added to its clips.
  async function stemsFromVersion() {
    if (busy || !edit.run) return;
    const run = await Store.getRun(edit.run.id), es = editState(run);
    if (!es || !es.ok) { editSay(es ? es.reason : 'This run can no longer be edited.', 'err'); return; }
    const roles = editStemRoles(run), unit = EDIT_UNIT(), parentId = run.lyriaIds.mix;
    if (!roles.length) return;
    if (S.dry) return editDryRun(roles.map(r => ({ label: r.label, prompt: Lyria.ISOLATE[r.id], previousId: parentId })), `Live, each part is isolated from this version (${roles.length} × ${money(unit)} = ${money(roles.length * unit)}) and added to its clips.`);
    if (!(await editPreflight(roles.length * unit))) return;
    stopHeard(true); showRefusal(null); setBusy(true); abortCtl = new AbortController();
    try {
      const out = await showRunInResult(run);
      for (let i = 0; i < roles.length; i++) {
        const c = { role: roles[i].id, label: roles[i].label, prompt: Lyria.ISOLATE[roles[i].id] };
        editSay(`Isolating ${c.label.toLowerCase()} (${i + 1} of ${roles.length}) · est. ${money(unit)} (Lyria 4 takes a few minutes)…`, 'busy');
        try {
          const r = await Lyria.generate({ key: apiKey, prompt: c.prompt, length: 'song4', previousId: parentId, signal: abortCtl.signal, onStatus: t => editSay(t, 'busy') });
          (run.lyriaIds = run.lyriaIds || {})[c.role] = r.id;
          run.spentUsd = Math.round(((run.spentUsd || 0) + unit) * 10000) / 10000; run.estCostUsd = Math.round(((run.estCostUsd || 0) + unit) * 100) / 100; balSpend(unit);
          await addFile(run, c, new Blob([r.bytes], { type: r.mime }), r.mime, out);
          await Store.putRun(run);
        } catch (e) {
          if (!e.refused) throw e;
          (run.refusals = run.refusals || []).push({ role: c.role, reason: e.reason || '', message: e.message });
          showRefusal(`${c.label}: refused`, e.message + (i < roles.length - 1 ? '\nContinuing with the remaining parts.' : ''));
          await Store.putRun(run);
        }
      }
      editSay(`Done: parts added to v${run.version || 1}.`);
    } catch (e) {
      editSay(e.message || String(e), 'err');
    } finally {
      edit.run = run; setBusy(false); abortCtl = null; renderCost(); renderHistory(); renderEdit();
    }
  }
  function wireEdit() {
    $('editStarters').addEventListener('click', e => { const b = e.target.closest('[data-tpl]'); if (b) fillTemplate(b.dataset.tpl); });
    $('editSections').addEventListener('click', e => { const b = e.target.closest('[data-sec]'); if (b) insertSection(b.dataset.sec); });
    $('editText').addEventListener('input', renderEdit);
    for (const id of ['editFrom', 'editTo', 'editSecs']) $(id).addEventListener('input', refillTemplate);
    $('editSend').onclick = sendEdit;
    $('editStems').onclick = stemsFromVersion;
    $('editCancel').onclick = () => { if (busy && abortCtl) abortCtl.abort(); else closeEdit(); };
    $('editClose').onclick = closeEdit;
    $('result').addEventListener('click', e => { const b = e.target.closest('[data-edit-run]'); if (b && !b.disabled) openEdit(b.dataset.editRun); });
  }

  // ---------- info tooltips ----------
  /* Every <button class="info" data-info="key"> shows INFO[key] in one shared popup (#tip):
     on hover and keyboard focus, or on tap for touch screens. Esc, scrolling or moving away hides it. */
  const INFO = {
    dry: ['Dry run', 'Shows the exact request that would be sent, to Google for Lyria or to your pod for ACE-Step and Flash, and what it would cost, without sending anything. Nothing is charged. Turn it off when you’re ready to generate for real.'],
    apikey: ['Gemini API key', 'For Lyria and Songs like this mix. Your key from Google AI Studio. It stays in this browser and is sent only to Google in a request header. Restrict it to the Generative Language API and this site in Google Cloud.'],
    remember: ['Remember the key', 'Keeps the key in this browser’s storage so you don’t have to paste it each visit. Leave it off on shared computers; Forget removes it.'],
    balance: ['Prepay balance', 'Google has no way to read your balance automatically. Type the figure AI Studio shows; the app subtracts about $0.04 per clip or $0.08 per song and shows what’s left next to Current mix. Only this browser sees it.'],
    balanceBadge: ['Balance remaining', 'Your estimated Gemini prepay balance: the figure you entered minus about $0.04 per clip or $0.08 per song since then. Amber means under about 10 generations left, red means it’s used up. Click it to update the figure from AI Studio.'],
    folder: ['Output folder', 'Chrome or Edge only. Pick a folder and every run is written to output/<timestamp>_<genres>/, with history.json kept up to date beside it. Without one, clips stay in this browser with download links.'],
    mix: ['Current mix', 'The genres you picked, in order. The first is the primary style and leads the prompt; the rest are blended in as secondary elements. ↑ makes one primary, × removes it. The clash badge shows how far apart they are.'],
    surprise: ['Surprise me', 'Picks 2–3 random genres, weighted toward a clash score of 0.4–0.7: different enough to be interesting, close enough not to be noise. Your other settings stay as they are.'],
    genres: ['Genres', '{n} genres in {f} families. Click a chip to add or remove it; the number on a chip is its place in the mix. Type in search to filter; Enter adds the first match, Esc clears. Collapse all folds the families.'],
    tempo: ['Tempo', 'Beats per minute. It jumps to the middle of the primary genre’s typical range when the primary changes; the hint shows that range. Trim also uses it to snap to bars and beats.'],
    energy: ['Energy', 'How intense the track is, from low (calm, sparse) to high (driving, dense). It becomes “low energy”, “medium energy” and so on in the prompt.'],
    mood: ['Mood', 'The emotional color of the track. It’s the first word of the prompt, e.g. “Dreamy house track…”.'],
    key: ['Key', 'Major sounds bright, minor darker, modal uses one of the seven modes, ambiguous avoids a clear home key. Add a key from the menu below, or leave it on Any to let Lyria choose.'],
    root: ['Key menu', 'The home note. Any key lets Lyria choose. A chosen key is spelled the way musicians write it for that scale, e.g. D-flat major but C-sharp minor. Stems all share it.'],
    mode: ['Mode', 'Shown when Modal is selected. The seven modes run from brightest (Lydian, dreamy) to darkest (Locrian, unstable). Ionian is the same as major and Aeolian the same as natural minor. Any mode lets Lyria choose.'],
    arrangement: ['Arrangement', 'The track’s shape: a gradual build-up, building to a drop, stripped-down, or loop-friendly with a steady groove. None leaves it to the model.'],
    seed: ['Seed', 'The model’s dice roll. The style comes from the prompt; the seed picks which take you get. Same prompt + same seed gives the same track again, so lock it to hear the effect of changing one setting.'],
    seedRandom: ['New random seed', 'On: every Generate rolls a new seed, so you get a different track from the same recipe. Off: the seed is locked. Restoring a run from history locks its seed.'],
    prompt: ['Prompt', 'The text sent to the engine, rebuilt live from your choices. For Lyria it is a sentence; for Flash it is the same sentence without the length (the duration, tempo and key go in their own fields); for ACE-Step it is a list of comma-separated style tags. You can edit it directly; live updates then pause until you press Reset. English only, and don’t name real artists. Switching engine rebuilds it.'],
    length: ['Length (Lyria)', 'Clip: always 30 seconds, about $0.04. Full song: about 2–3 minutes, about $0.08. You pay per generation, not per second, so trimming afterwards doesn’t lower the cost. ACE-Step and Flash have a Duration slider instead.'],
    engine: ['Engine', 'Lyria 3 is Google’s model, called with your Gemini key and billed per clip. ACE-Step runs on your own RunPod pod with your pod key: no per-clip charge (RunPod bills the pod by the hour), any length from 10 seconds to 10 minutes, always instrumental. Flash (ACE Music v1 Flash) also runs on your own pod, behind a small proxy with its own key: any length from 10 seconds to 10 minutes, and it sings the lyrics you write. All three use the same genres, tempo, mood, key and seed. Set up each under API keys & settings.'],
    aceDuration: ['Duration (ACE-Step)', 'How long the track is, from 10 seconds to 10 minutes in 5-second steps. Longer tracks take longer on the pod. There is no per-clip charge; RunPod bills the pod by the hour while it runs.'],
    flashDuration: ['Duration (Flash)', 'How long the song is, from 10 seconds to 10 minutes in 5-second steps. Longer songs take longer to render; the page waits for the whole song before playing it. There is no per-clip charge; RunPod bills the pod by the hour while it runs.'],
    flashLyrics: ['Lyrics (Flash)', 'The words Flash sings, in any of about 30 languages. Use section tags such as [Verse 1], [Chorus] or [Chorus - Full Band] to shape each part. Leave it empty and the song is an instrumental. The description and the lyrics together can be at most 4096 characters. They are sent only to your Flash address, and saved in this browser with your other settings.'],
    flashUrl: ['Flash address', 'Where the Flash proxy runs, like https://<pod-id>-8002.proxy.runpod.net (port 8002 on your RunPod pod), or http://localhost:8002 for a pod on this computer. Only RunPod and localhost addresses are accepted, so the Flash key can never be sent anywhere else.'],
    flashKey: ['Flash key', 'The key the Flash proxy on your pod asks for. It stays in this browser and is sent only to the Flash address above, as an Authorization header. It is not your Gemini key or the ACE-Step pod key.'],
    flashRemember: ['Remember the Flash key', 'Keeps the Flash key in this browser’s storage so you don’t have to paste it each visit. Leave it off on shared computers; Forget removes it.'],
    flashCheck: ['Check Flash', 'Asks the Flash service (through the proxy) whether it is up, and shows what it says about itself. It generates nothing. A stopped pod, a wrong key or a blocked site each give a different message.'],
    acePod: ['Pod address', 'Where your ACE-Step API runs, like https://<pod-id>-8000.proxy.runpod.net (port 8000 on your RunPod pod), or http://localhost:8000 for a pod on this computer. Only RunPod and localhost addresses are accepted, so the pod key can never be sent anywhere else.'],
    aceKey: ['Pod API key', 'The key your pod’s API asks for. On the pod it is in /workspace/.ace_env. It stays in this browser and is sent only to the pod address above, as an Authorization header. The pod allows this site only after the CORS step below, unless you run Randomash on localhost.'],
    aceRemember: ['Remember the pod key', 'Keeps the pod key in this browser’s storage so you don’t have to paste it each visit. Leave it off on shared computers; Forget removes it.'],
    aceCheck: ['Check pod', 'Asks the pod whether it is up and which models it has loaded, and fills the Model menu with them. It runs no generation. A stopped pod, a wrong key or a blocked site each give a different message.'],
    aceModel: ['Model', 'Which ACE-Step model makes the music. Pod default uses whatever the pod loaded first. The menu offers the same models as Spec to AI Music; after Check pod, the ones the pod has loaded come first and the rest say “not loaded on the pod”, which may fail or need the pod to load them first. Turbo models are fast (8 steps); SFT models sound better but need about 50.'],
    lora: ['LoRA', 'A style add-on loaded on your pod (Alt rock). It is one setting for the whole pod, not per song: on each Generate, Randomash sets it to match this switch right before sending each song, and if that fails the song isn’t sent. On, the LoRA’s trigger word is added to the start of the prompt that is sent (your text box isn’t changed); off, it is left out. The switch starts from the pod’s real state when the page opens, and is greyed out when the pod has no LoRA loaded or can’t be reached.'],
    loraScale: ['LoRA strength','How strongly the LoRA shapes the sound, from 0 (no effect) to 1 (full). Sent to the pod right before the switch on each Generate. Shown only while the LoRA is on.'],
    aceSteps: ['Steps','How many refinement steps the pod runs. Leave it blank for the usual value: 8 for turbo models, 50 for others. With Pod default, Randomash asks the pod which model that is when the page opens, so blank means 8 on an xl-turbo pod; the box shows what it will send. More steps take longer.'],
    aceCors: ['Allow this website on the pod', 'Browsers only let a website talk to the pod if the pod allows it. ACE-Step allows localhost out of the box, so Randomash on localhost just works. For the online version, run the command shown on the pod to add this site, then restart the ACE-Step API server. Redo it if the pod’s code is replaced.'],
    vocals: ['Vocals (Lyria)', 'Lyria and Flash; ACE-Step makes instrumentals. Off: the prompt says “instrumental”. On: the primary genre picks the vocal style, e.g. “with deep guttural growled vocals” for death metal or “with rhythmic rapped vocals” for boom bap; hover a genre to see its style. Lyria writes its own lyrics, in English; any lyrics it returns appear as the Model note. Flash sings only the lyrics you write in the box that appears; with no lyrics it makes an instrumental. Don’t ask for a real singer’s voice. With Stems, vocals become a fifth part.'],
    stems: ['Stems', 'Makes separate generations for drums, bass, chords and pads, and melody (plus a vocals part with Lyria, or with Flash when you wrote lyrics, when Vocals is on), all with the same tempo, key and seed. Four or five times the cost with Lyria, four or five pod runs with ACE-Step or Flash, and as separate takes they may not line up perfectly. With Lyria 4 song it works differently: Lyria 4 makes the full mix, then isolates each part from that same mix, so the parts line up with it and with each other ($0.10 for the mix plus $0.10 per part).'],
    split: ['gp-master splitter', 'Generates one mix (with Lyria, ACE-Step or Flash), then separates drums, bass and “other” in your browser with gp-master, plus vocals when Vocals is on (Lyria, or Flash with lyrics). Costs one generation and the parts line up exactly. Downloads about 60 MB of models the first time (about 125 MB with vocals).'],
    songspec: ['Song spec (loop)', 'Downloads <genres>-loop.songspec.md, a GP Song Tools song spec for a Suno loop (request: sound, loop: true, instrumental: true) with this tempo and, for a major or minor key, the key. Its Sound section is the prompt above with the vocals and the Lyria length wording taken out, up to 500 characters; Notes lists the genres and settings. Open it in Spec to Suno, or give it to Claude. Free: made in your browser, nothing is sent.'],
    similar: ['Songs like this mix', 'Finds released songs that sound like your blend, from two sources. ListenBrainz lists songs tagged with all your genres by the MusicBrainz community (no key needed; the tag may be on the song, its album or its artist). Gemini (with your key, one small text request, not Lyria) names a few real songs that already mix these genres, and MusicAtlas finds songs that sound near each of them. Songs found by both sources, or near more than one seed, come first. Similarity is loose, so treat them as nearby, not exact. Preview loads Spotify’s player (a 30-second clip, or the whole song if you’re signed in to Spotify in this browser), or YouTube’s when there’s no Spotify link; nothing loads until you click. Seed songs MusicAtlas hasn’t analysed yet may need a minute; try again. Blueprint opens GP Blueprint with that song (and its YouTube link) filled in, so you can build a Suno and Mozart AI kit from a real recording of your blend; nothing runs until you press Generate there.'],
    bands: ['Bands to mash (Suno only)', 'Up to four band or artist names, separated by commas, for the Suno loop spec only. They lead its loop description: one band gives “in the style of …”, more give “a mash-up of the styles of … and …”, and the rest of the description is shortened to stay within Suno’s 500 characters. Suno accepts many band names and leans into their sound, but refuses some (Deftones, Metallica and Daft Punk in a December 2026 test), and one refused name fails the whole loop, so one or two bands work best. Spec to Suno says which name was refused and offers to send again without it. Lyria, ACE-Step and Flash prompts never include them. Remembered in this browser.'],
    generate: ['Generate and cost', 'Sends the prompt to the chosen engine. With Lyria the estimate shows the cost before you click, and what your balance would be afterwards. With ACE-Step or Flash there is no per-clip charge and your Lyria balance is left alone; RunPod bills the pod by the hour. Requests run one at a time; Cancel stops the rest.'],
    edit: ['Edit a Lyria 4 song', 'Describe a change and Lyria 4 makes a new version of the song, keeping what you didn’t ask to change: replace a part, extend the end, add an intro, rewrite lyrics, or restyle it. Each edit costs $0.10 (same as a song) and is saved as the next version under the original in History. Google keeps a Lyria 4 song for 55 days, counted from when that version was made; after that it can’t be edited. Only Lyria 4 songs can be edited.'],
    editBtn: ['Edit button', 'Opens the edit panel for this version of the song. It is greyed out when Google no longer keeps the song (55 days after it was made) or the song has no saved Google id. Lyria 3, ACE-Step and Flash songs can’t be edited.'],
    editStarters: ['Quick starters', 'Each button fills the box below with example wording, in Google’s own style, that you can change freely. Replace a part and Extend the end use the time or seconds fields; the text in [square brackets] is for you to fill in. Nothing is sent until you press Send edit.'],
    editTimes: ['From and to', 'The part of the song to replace, as minutes:seconds (like 0:40 to 0:55). Changing them rewrites the starter text, as long as you haven’t edited that text yourself.'],
    editSecs: ['Extend by', 'How many seconds to add to the end of the song. A Lyria 4 song can be about 5 minutes long at most, so a long song may not have room.'],
    editSections: ['Sections in this song', 'Names taken from the song plan Lyria 4 returned with this version (like Intro, Verse 2, Chorus). Click one to put its name in the box where the cursor is, so you can say “the second chorus”. Not shown when the plan has no section names.'],
    editText: ['What to change', 'Your instruction, in plain English. Lyria keeps everything you don’t mention. Say where (a time range or a section name), what to change and what to keep. For a new intro, say “prepend”, not “replace the intro”. Don’t name real artists. Up to 1,500 characters.'],
    editSend: ['Send edit', 'Sends the instruction to Lyria 4 with this version’s id, and costs $0.10 on success; the balance estimate drops by that. With Dry run on it only shows the request. The request is never sent twice automatically, so a network error doesn’t double-charge. Cancel stops it. The result is saved as the next version under the original.'],
    editStems: ['Stems from this version', 'Isolates the drums, bass, chords and pads, and melody (plus vocals if this song has vocals) from this exact version, one request each at $0.10, and adds them to this version’s clips. The cost is shown on the button. Parts the version already has are skipped.'],
    editVersions: ['Versions', 'Edited versions are grouped under the song they came from: v1 is the original, then v2, v3 and so on, each with its own play, download, restore, edit and delete. Deleting the original keeps its versions together; deleting never refunds the balance.'],
    history: ['History', 'Every run you generate, newest first. Click one to restore its genres, settings, key and seed. ☆ stars a run, the 1–5 stars rate it, and the notes box is for your comments. Edited Lyria 4 songs are grouped under the original (v1, v2, …).'],
    autoMatch: ['Auto-play matches', 'When the genres in your mix match a run you’ve already made (same genres, any order), play one of its saved clips straight away. With several matching runs it picks one at random. Only clips stored in this browser count; stems and trims are left out. Untick to turn it off.'],
    heard: ['Heard before', 'A clip you already made with exactly these genres, playing from your history. Another plays a different matching clip, picked at random; Stop closes it. It stops by itself when you change the mix or press Generate. Some browsers won’t start sound by themselves; then press ▶.'],
    starOnly: ['★ only','Show only runs you’ve starred.'],
    exportImport: ['Export and import', 'Export saves your history (settings, prompts, ratings, notes) as history.json. Import merges one back in. Audio isn’t included; it stays in the browser that made it.'],
    trim: ['Trim', 'Drag across the waveform to pick a region; it snaps to bars or beats on the clip’s measured beat grid (its measured tempo, counted from its first downbeat), or the run’s tempo from 0:00 when no steady beat was found. Loop region plays it on repeat; Save trimmed WAV adds the cut to this run. Free, as it all happens in your browser.']
  };
  const tip = $('tip');
  let tipFor = null, tipShownAt = 0;
  function initInfo(root) {
    (root || document).querySelectorAll('button.info:not([data-ready])').forEach(b => {
      const t = INFO[b.dataset.info];
      if (!t) return;
      b.dataset.ready = 1; b.textContent = 'i'; b.setAttribute('aria-label', 'About ' + t[0]);
    });
  }
  /* What a genre chip adds to the prompt, as primary and as secondary. Mirrors Mix.composePrompt:
     a primary contributes its name, tempo and first two instruments (three when alone);
     a secondary contributes "blended with … elements" and its first instrument. */
  function chipTip(id) {
    const g = IDX && IDX.byId[id]; if (!g) return null;
    const pos = S.genres.indexOf(id), mood = S.mood[0].toUpperCase() + S.mood.slice(1);
    const lines = [];
    if (pos === 0) lines.push('In your mix now as the primary genre.');
    else if (pos > 0) lines.push('In your mix now as a secondary genre.');
    if (isAce()) {
      lines.push(`As primary: first tag “${g.name}”, tempo ${Mix.defaultTempo(g)} BPM sent as the BPM field, instruments ${g.instruments[0]} and ${g.instruments[1]} (plus ${g.instruments[2]} when it’s the only genre).`);
      lines.push(`As secondary: tag “${g.name}” plus its first instrument, ${g.instruments[0]}.`);
      return [`${g.name} · ${g.bpm[0]}–${g.bpm[1]} BPM · ${g.familyName}`, lines];
    }
    lines.push(`As primary: “${mood} ${g.name} track…”, tempo set to ${Mix.defaultTempo(g)} BPM, featuring ${g.instruments[0]} and ${g.instruments[1]} (plus ${g.instruments[2]} when it’s the only genre).`);
    lines.push(`As secondary: “…blended with ${g.name} elements…”, adding ${g.instruments[0]}.`);
    lines.push(`Vocals${S.vocals ? '' : ' (when ticked)'}${isFlash() ? ' and lyrics are written' : ''}, as primary: “…${Mix.vocalStyle(g)}…”; as secondary it doesn’t change the voice.`);
    if (isFlash()) lines.push('Flash’s description is this same sentence without the length; the duration, tempo and key travel in their own fields.');
    return [`${g.name} · ${g.bpm[0]}–${g.bpm[1]} BPM · ${g.familyName}`, lines];
  }
  function tipContent(b) {
    if (b.classList.contains('chip')) return chipTip(b.dataset.id);
    const t = INFO[b.dataset.info]; if (!t) return null;
    return [t[0], [t[1].replace('{n}', IDX ? IDX.list.length : 'All').replace('{f}', IDX ? IDX.families.length : 'their')]];
  }
  function showTip(b) {
    const t = tipContent(b); if (!t) return;
    tip.innerHTML = `<b>${esc(t[0])}</b>` + t[1].map(esc).join('<br>');
    tip.classList.toggle('wide', b.classList.contains('chip'));
    if (tip.hidden || tipFor !== b) tipShownAt = Date.now();
    tip.hidden = false; tipFor = b; b.setAttribute('aria-describedby', 'tip');
    const r = b.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight, m = 8;
    let x = r.left + r.width / 2 - w / 2, y = r.bottom + 8;
    if (y + h > innerHeight - m) y = r.top - h - 8;
    tip.style.left = Math.max(m, Math.min(x, innerWidth - w - m)) + 'px';
    tip.style.top = Math.max(m, y) + 'px';
  }
  function hideTip() { if (tipFor) tipFor.removeAttribute('aria-describedby'); tip.hidden = true; tipFor = null; }
  // ⓘ buttons show at once; genre chips after a short pause so sweeping the mouse across the grid
  // doesn't flash popups. Touch: ⓘ opens on tap (below); a chip tap just selects it, no popup.
  let chipTimer = null;
  const TIPPABLE = 'button.info, #families .chip';
  document.addEventListener('pointerover', e => {
    const b = e.target.closest(TIPPABLE); if (!b || e.pointerType === 'touch') return;
    clearTimeout(chipTimer);
    if (b.classList.contains('chip')) chipTimer = setTimeout(() => showTip(b), 350); else showTip(b);
  });
  document.addEventListener('pointerout', e => {
    const b = e.target.closest(TIPPABLE);
    if (b && e.pointerType !== 'touch' && !b.contains(e.relatedTarget)) { clearTimeout(chipTimer); hideTip(); }
  });
  document.addEventListener('focusin', e => { if (e.target.matches(TIPPABLE)) showTip(e.target); });
  document.addEventListener('focusout', e => { if (e.target.matches(TIPPABLE)) hideTip(); });
  document.addEventListener('click', e => {
    const b = e.target.closest('button.info');
    if (b) {
      e.preventDefault(); e.stopPropagation();   // never toggles the checkbox label it sits in
      // A tap focuses the button (showing the tip) and then clicks it: only a later tap closes it.
      const fresh = Date.now() - tipShownAt < 400;
      if (tipFor === b && !tip.hidden && !fresh && e.pointerType !== 'mouse') hideTip(); else showTip(b);
    }
    else if (e.target.closest('#families .chip') && e.pointerType === 'mouse') {
      const c = e.target.closest('.chip'); setTimeout(() => showTip(c), 0);   // refresh "in your mix now" after the toggle
    }
    else if (!e.target.closest('#tip')) hideTip();
  }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hideTip(); });
  // Follow the button while the page scrolls; hide once it leaves the screen.
  const retip = () => {
    if (!tipFor || tip.hidden) return;
    const r = tipFor.getBoundingClientRect();
    if (!tipFor.isConnected || r.bottom < 0 || r.top > innerHeight) hideTip(); else showTip(tipFor);
  };
  addEventListener('scroll', retip, { passive: true, capture: true });
  addEventListener('resize', retip);
  new MutationObserver(() => initInfo()).observe(document.body, { childList: true, subtree: true });
  initInfo();

  // test hooks (harmless in production)
  window.Randomash = { state: S, setGenres, surprise: () => $('surprise').click(), composed };

  boot();
})();
