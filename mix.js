/* Randomash mix logic: genre catalogue helpers, pair clash scores, Surprise me,
   and the Lyria prompt template. No DOM access, so the same file runs in the
   browser (as a classic script, exposing window.Mix) and in Node (require). */
(function (root) {
  'use strict';

  const MOODS = ['melancholic', 'euphoric', 'tense', 'dreamy', 'nostalgic', 'aggressive', 'playful', 'sensual',
    'cinematic', 'hopeful', 'mysterious', 'triumphant', 'serene', 'gritty', 'bittersweet', 'hypnotic'];

  const KEY_FEELS = {
    major: 'in a bright major key',
    minor: 'in a minor key',
    modal: 'with modal harmony',
    ambiguous: 'with harmonically ambiguous chords'
  };

  /* Key roots. `ui` is the menu label; `major` / `minor` are the conventional spellings for that
     scale, written out in words for the English-only prompt. Modal and ambiguous use `major`. */
  const KEY_ROOTS = [
    { id: 'C',  ui: 'C',     major: 'C',       minor: 'C' },
    { id: 'Db', ui: 'C♯/D♭', major: 'D-flat',  minor: 'C-sharp' },
    { id: 'D',  ui: 'D',     major: 'D',       minor: 'D' },
    { id: 'Eb', ui: 'D♯/E♭', major: 'E-flat',  minor: 'E-flat' },
    { id: 'E',  ui: 'E',     major: 'E',       minor: 'E' },
    { id: 'F',  ui: 'F',     major: 'F',       minor: 'F' },
    { id: 'Gb', ui: 'F♯/G♭', major: 'F-sharp', minor: 'F-sharp' },
    { id: 'G',  ui: 'G',     major: 'G',       minor: 'G' },
    { id: 'Ab', ui: 'G♯/A♭', major: 'A-flat',  minor: 'G-sharp' },
    { id: 'A',  ui: 'A',     major: 'A',       minor: 'A' },
    { id: 'Bb', ui: 'A♯/B♭', major: 'B-flat',  minor: 'B-flat' },
    { id: 'B',  ui: 'B',     major: 'B',       minor: 'B' }
  ];
  const rootById = id => KEY_ROOTS.find(r => r.id === id);

  /* The seven modes, brightest to darkest, each with a one-word mood for the menu.
     `minorish` modes (flat third) use the minor spelling of the root, e.g. C-sharp Dorian. */
  const MODES = [
    { id: 'lydian',     name: 'Lydian',     mood: 'dreamy',      minorish: false },
    { id: 'ionian',     name: 'Ionian',     mood: 'bright',      minorish: false },
    { id: 'mixolydian', name: 'Mixolydian', mood: 'bluesy',      minorish: false },
    { id: 'dorian',     name: 'Dorian',     mood: 'soulful',     minorish: true },
    { id: 'aeolian',    name: 'Aeolian',    mood: 'melancholic', minorish: true },
    { id: 'phrygian',   name: 'Phrygian',   mood: 'tense',       minorish: true },
    { id: 'locrian',    name: 'Locrian',    mood: 'unstable',    minorish: true }
  ];
  const modeById = id => MODES.find(m => m.id === id);

  // Short label for history, e.g. "G♯/A♭ major", "D Dorian", "Dorian", "" when nothing specific.
  function keyLabel(key, root, mode) {
    const r = rootById(root), m = key === 'modal' && modeById(mode);
    if (m) return (r ? r.ui + ' ' : '') + m.name;
    return r ? r.ui + ' ' + key : '';
  }

  /* Key clause: feel alone when no root is chosen (Lyria picks the key), otherwise feel + root.
     With Modal, a chosen mode is named ("in D Dorian mode" / "in the Dorian mode"). */
  function keyClause(key, root, mode) {
    const r = rootById(root), m = key === 'modal' && modeById(mode);
    if (m) return r ? `in ${m.minorish ? r.minor : r.major} ${m.name} mode` : `in the ${m.name} mode`;
    if (!r) return KEY_FEELS[key] || KEY_FEELS.minor;
    if (key === 'major') return 'in ' + r.major + ' major';
    if (key === 'modal') return 'with modal harmony centered on ' + r.major;
    if (key === 'ambiguous') return 'with harmonically ambiguous chords centered on ' + r.major;
    return 'in ' + r.minor + ' minor';
  }

  const ARRANGEMENTS = {
    none: '',
    buildup: 'with a gradual build-up',
    drop: 'building to a big drop',
    stripped: 'stripped-down arrangement',
    loop: 'loop-friendly structure with a steady groove'
  };

  // Stem roles for "stems by separate generations". Each replaces the instrument list.
  const STEM_ROLES = [
    { id: 'drums', label: 'Drums', text: 'drums and percussion only, no bass, no chords, no melody' },
    { id: 'bass', label: 'Bass', text: 'bassline only, no drums, no chords, no melody' },
    { id: 'chords', label: 'Chords and pads', text: 'chords and pads only, no drums, no bass, no lead melody' },
    { id: 'melody', label: 'Melody', text: 'lead melody only, no drums, no bass, no chords' }
  ];
  // Added as a fifth stem only when vocals are on. The instrument stems stay instrumental.
  const VOCAL_ROLE = { id: 'vocals', label: 'Vocals', text: 'lead vocals only, a cappella, no instruments' };
  const rolesFor = s => s.vocals ? STEM_ROLES.concat(VOCAL_ROLE) : STEM_ROLES;

  /* Voice wording. Tracks are instrumental unless vocals are on; a vocal stem always has vocals and
     an instrument stem never does. With vocals, the PRIMARY genre's style is used (genres.json: a
     genre's "vocals", else its family's), e.g. "with deep guttural growled vocals". Every style
     starts with "with", contains "vocal" and has no commas, so VOICE_RE can always find the clause.
     Voices are described generically, never as a real singer. */
  const VOICE = { off: 'instrumental', on: 'with vocals' };   // `on` is the fallback when no style is set
  const VOICE_RE = /, (?:instrumental|with [^,]*vocal[^,]*),/;
  const vocalStyle = g => (g && g.vocals) || VOICE.on;
  const voiceFor = (s, role, primary) => (role ? role.id === 'vocals' : !!s.vocals) ? vocalStyle(primary) : VOICE.off;
  // Replace the voice clause in a prompt (edited prompts, stem roles); leaves the prompt alone if it has none.
  const setVoice = (prompt, clause) => VOICE_RE.test(prompt) ? prompt.replace(VOICE_RE, ', ' + clause + ',') : prompt;
  const voiceIn = prompt => { const m = prompt.match(VOICE_RE); return m ? m[0].slice(2, -1) : null; };

  const energyWord = e => e < 20 ? 'low' : e < 40 ? 'medium-low' : e < 60 ? 'medium' : e < 80 ? 'medium-high' : 'high';
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;

  // Flatten the catalogue into an id -> genre map with family attached.
  function index(catalogue) {
    const byId = {}, list = [], near = {};
    for (const f of catalogue.families) {
      near[f.id] = f.near || [];
      for (const g of f.genres) {
        const x = Object.assign({ family: f.id, familyName: f.name }, g, { vocals: g.vocals || f.vocals || '' });
        byId[g.id] = x; list.push(x);
      }
    }
    NEAR = near;
    return { byId, list, near, families: catalogue.families };
  }

  // Family distance: same 0, neighbours (listed either way round) 0.5, otherwise 1.
  let NEAR = {};
  function famDist(a, b) {
    if (a.family === b.family) return 0;
    return ((NEAR[a.family] || []).includes(b.family) || (NEAR[b.family] || []).includes(a.family)) ? 0.5 : 1;
  }

  // Distance between two BPM ranges, allowing half/double-time compatibility. 0 = overlapping.
  function bpmGap(a, b) {
    const gap = (r, s) => Math.max(0, Math.max(r[0], s[0]) - Math.min(r[1], s[1]));
    const half = r => [r[0] / 2, r[1] / 2], dbl = r => [r[0] * 2, r[1] * 2];
    const direct = gap(a.bpm, b.bpm);
    const folded = Math.min(gap(half(a.bpm), b.bpm), gap(dbl(a.bpm), b.bpm)) + 6; // folding costs a little
    return clamp(Math.min(direct, folded) / 50, 0, 1);
  }

  /* Pair clash, 0..1. Mostly "how far apart are these two worlds", lifted by how
     assertive each genre is on its own. Tuned so that same-family pairs land
     roughly 0.1-0.4, neighbouring families 0.3-0.6, distant families 0.45-0.9. */
  let K = [1.2, 0.5, 0.22];
  function pairClash(a, b) {
    if (a.id === b.id) return 0;
    const dist = 0.30 * famDist(a, b)
      + 0.25 * bpmGap(a, b)
      + 0.20 * Math.abs(a.energy - b.energy)
      + 0.25 * Math.abs(a.acoustic - b.acoustic);
    return +clamp(K[0] * dist + K[1] * (a.clash + b.clash) / 2 - K[2], 0, 1).toFixed(3);
  }

  function mixClash(gs) {
    if (gs.length < 2) return 0;
    let s = 0, n = 0;
    for (let i = 0; i < gs.length; i++) for (let j = i + 1; j < gs.length; j++) { s += pairClash(gs[i], gs[j]); n++; }
    return +(s / n).toFixed(3);
  }

  // Weight for a clash score: full inside 0.4-0.7, tapering outside.
  function clashWeight(c) {
    if (c >= 0.4 && c <= 0.7) return 1;
    const d = c < 0.4 ? 0.4 - c : c - 0.7;
    return Math.exp(-(d * d) / (2 * 0.06 * 0.06)) * 0.6 + 0.02;
  }

  // Small seeded PRNG so Surprise me runs can be reproduced in tests.
  function rng(seed) {
    let t = (seed >>> 0) || 1;
    return () => { t += 0x6D2B79F5; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };
  }

  function pickWeighted(items, weights, rand) {
    const total = weights.reduce((a, b) => a + b, 0);
    let x = rand() * total;
    for (let i = 0; i < items.length; i++) { x -= weights[i]; if (x <= 0) return items[i]; }
    return items[items.length - 1];
  }

  /* Surprise me: pick a primary uniformly, then 1-2 partners weighted by clash.
     For a third genre the weight uses the average clash with both picks. */
  function surprise(idx, rand) {
    rand = rand || Math.random;
    const all = idx.list;
    const n = rand() < 0.5 ? 2 : 3;
    const picks = [all[Math.floor(rand() * all.length)]];
    while (picks.length < n) {
      const cands = all.filter(g => !picks.includes(g));
      const w = cands.map(g => clashWeight(mixClash(picks.concat(g))));
      picks.push(pickWeighted(cands, w, rand));
    }
    return picks.map(g => g.id);
  }

  function defaultTempo(g) { return Math.round((g.bpm[0] + g.bpm[1]) / 2); }

  // Pick instruments: 2 from the primary, 1 from each secondary (up to 5 total), no duplicates.
  function instrumentsFor(gs) {
    const out = [];
    const add = s => { if (s && !out.includes(s) && out.length < 5) out.push(s); };
    if (gs[0]) { add(gs[0].instruments[0]); add(gs[0].instruments[1]); }
    for (const g of gs.slice(1)) add(g.instruments[0]);
    if (gs.length === 1) add(gs[0].instruments[2]);
    return out;
  }

  const joinList = xs => xs.length <= 1 ? (xs[0] || '') : xs.length === 2 ? xs[0] + ' and ' + xs[1] : xs.slice(0, -1).join(', ') + ', and ' + xs[xs.length - 1];

  /* The prompt template:
     "{mood} {primary} track blended with {secondary} elements, {tempo} BPM, {energy} energy,
      {key feel}, featuring {instruments}, {arrangement}, {voice}, {length}, clean stereo mix."
     {voice} is "instrumental", or the primary genre's vocal style when s.vocals is on.
     {length} is s.lengthText ("30 seconds" for clips, a full-song phrase for songs); lengthText === null leaves it out (Flash).
     Empty parts are dropped. `role` (a STEM_ROLES entry) swaps the instrument clause. */
  function composePrompt(idx, s, role) {
    const gs = (s.genres || []).map(id => idx.byId[id]).filter(Boolean);
    if (!gs.length) return '';
    const head = cap(s.mood || 'cinematic') + ' ' + gs[0].name + ' track'
      + (gs.length > 1 ? ' blended with ' + joinList(gs.slice(1).map(g => g.name)) + ' elements' : '');
    const parts = [head,
      Math.round(s.tempo) + ' BPM',
      energyWord(s.energy) + ' energy',
      keyClause(s.key, s.root, s.mode),
      role ? role.text : 'featuring ' + joinList(instrumentsFor(gs)),
      ARRANGEMENTS[s.arrangement] || '',
      voiceFor(s, role, gs[0]), s.lengthText === null ? '' : s.lengthText || '30 seconds', 'clean stereo mix'];
    return parts.filter(Boolean).join(', ') + '.';
  }


  /* ACE-Step tag prompt: comma-separated tags (about 8-15). Tempo and key travel in the bpm and
     key_scale fields, so they are not in the tags, except a mode or "modal/ambiguous" feel, which a
     key_scale cannot carry. `role` (a STEM_ROLES entry) swaps the instrument tags. Always instrumental. */
  const ACE_ARRANGEMENTS = { buildup: 'gradual build-up', drop: 'big drop', stripped: 'stripped-down', loop: 'loop-friendly' };
  function aceKeyTag(s) {
    const r = rootById(s.root), m = s.key === 'modal' && modeById(s.mode);
    if (s.key === 'modal') return m ? m.name + ' mode' : 'modal harmony';
    if (s.key === 'ambiguous') return 'harmonically ambiguous';
    if (s.key === 'major' || s.key === 'minor') return r ? '' : s.key + ' key';
    return '';
  }
  function aceTags(idx, s, role) {
    const gs = (s.genres || []).map(id => idx.byId[id]).filter(Boolean);
    if (!gs.length) return '';
    const tags = gs.map(g => g.name).concat([s.mood || 'cinematic', energyWord(s.energy) + ' energy', aceKeyTag(s)],
      role ? [role.text] : instrumentsFor(gs), [ACE_ARRANGEMENTS[s.arrangement] || '', 'instrumental']);
    return tags.filter(Boolean).join(', ');
  }
  // An edited tag prompt for a stem: add the role's tags unless they are already there.
  function aceRolePrompt(prompt, role) {
    prompt = String(prompt || '').trim().replace(/[,\s]+$/, '');
    return prompt.includes(role.text) ? prompt : (prompt ? prompt + ', ' : '') + role.text;
  }

  /* Role prompt derived from an edited main prompt: replace the "featuring ..." clause if present.
     `style` is the primary genre's vocal style, used by the vocal stem if the prompt has none. */
  function rolePromptFrom(prompt, role, style) {
    // The instrument list itself contains commas, so cut up to the next clause the template adds after it.
    const re = /featuring .*?(?=, (?:with a gradual|building to|stripped-down|loop-friendly|instrumental|with [^,]*vocal)|\.\s*$)/i;
    // Instrument stems drop the vocals; the vocal stem keeps a vocal clause you typed, else the genre's style.
    const cur = voiceIn(prompt);
    prompt = setVoice(prompt, role.id !== 'vocals' ? VOICE.off : (cur && cur !== VOICE.off ? cur : style || VOICE.on));
    if (re.test(prompt)) return prompt.replace(re, role.text);
    return prompt.replace(/\.\s*$/, '') + ', ' + role.text + '.';
  }

  /* Song spec for a Suno loop (GP Song Tools format, gp-songtools/toolsmenu songspec/SPEC.md), laid out
     like its blank-sound template. Always instrumental. The Sound section is the prompt (edited or not)
     with the voice clause forced to "instrumental", the Lyria length wording removed and a chosen
     major/minor key written as e.g. "C# minor" so Spec to Suno recognises it; at most 500 characters. */
  const SOUND_MAX = 500;
  const shortRoot = r => r.replace('-flat', 'b').replace('-sharp', '#');
  function specKey(s) {
    const r = rootById(s.root);
    if (!r || (s.key !== 'major' && s.key !== 'minor')) return '';
    return shortRoot(s.key === 'major' ? r.major : r.minor) + ' ' + s.key;
  }
  function soundText(s, prompt, max) {
    max = max || SOUND_MAX;
    let t = String(prompt || '').replace(/\s+/g, ' ').trim();
    t = voiceIn(t) ? setVoice(t, VOICE.off) : t;
    // Any other vocal wording someone typed goes too: a loop here never has vocals.
    t = t.replace(/,\s*with [^,]*vocals?[^,]*(?=[,.]|$)/gi, '');
    if (s.lengthText) t = t.split(', ' + s.lengthText).join('');
    const k = specKey(s);
    if (k) t = t.replace(keyClause(s.key, s.root, s.mode), 'in ' + k);
    t = t.replace(/[.\s]+$/, '');
    if (!/\binstrumental\b/i.test(t)) t += ', instrumental';
    t += '.';
    // Over the limit: drop whole clauses from the end, keeping "instrumental".
    while (t.length > max) {
      const parts = t.replace(/\.$/, '').split(', ').filter(p => !/^instrumental$/i.test(p));
      if (parts.length < 2) { t = t.slice(0, max - 15).replace(/[\s,.]+\S*$/, '') + ', instrumental.'; break; }
      parts.pop(); t = parts.join(', ') + ', instrumental.';
    }
    return t;
  }
  // Frontmatter values are quoted only when the format needs it (starts with a quote/bracket, or has ": " / " #").
  const fmVal = v => { v = String(v); return /^["'[{]|: | #/.test(v) ? '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"' : v; };
  /* Band names to mash, for Suno only (Suno accepts a band name since about December 2026; Lyria
     prompts never name artists). "A, B" / "A + B" / "A; B" → up to 4 names ("and" and "&" stay inside a name). */
  function bandList(text) {
    return String(text || '').split(/\s*[,+;]\s*/).map(b => b.replace(/\s+/g, ' ').trim().slice(0, 60))
      .filter(Boolean).filter((b, i, a) => a.findIndex(x => x.toLowerCase() === b.toLowerCase()) === i).slice(0, 4);
  }
  function bandClause(bands) {
    const b = Array.isArray(bands) ? bands : bandList(bands);
    if (!b.length) return '';
    if (b.length === 1) return 'in the style of ' + b[0];
    return 'a mash-up of the styles of ' + b.slice(0, -1).join(', ') + ' and ' + b[b.length - 1];
  }
  function soundSpec(idx, s, prompt, now) {
    const gs = (s.genres || []).map(id => idx.byId[id]).filter(Boolean);
    const title = (gs.map(g => g.name).join(' + ') + ' loop').slice(0, 256);
    const bands = bandList(s.bands), clause = bandClause(bands);
    const body = soundText(s, prompt || composePrompt(idx, s), clause ? SOUND_MAX - clause.length - 2 : SOUND_MAX);
    const sound = clause ? clause + ', ' + body.charAt(0).toLowerCase() + body.slice(1) : body;
    const key = specKey(s), d = now || new Date();
    const kl = keyLabel(s.key, s.root, s.mode);
    const set = [['schema_version', 1], ['request', 'sound'], ['title', title], ['bpm', Math.round(s.tempo)], ['key', key],
      ['bpm_key_by', 'gp-randomash'], ['instrumental', 'true'], ['model', ''], ['voice_id', ''], ['vocal_gender', ''],
      ['weirdness', ''], ['style_influence', ''], ['variety', ''], ['audio_influence', ''], ['duration', ''],
      ['max_mode', ''], ['cover_source', ''], ['loop', 'true']];
    const notes = [
      'Made by Randomash on ' + d.toISOString().slice(0, 16) + 'Z.',
      'Genres: ' + gs.map((g, i) => g.name + (i ? '' : ' (primary)')).join(', '),
      'Mood: ' + (s.mood || 'cinematic') + ' · Energy: ' + energyWord(s.energy) + ' · Tempo: ' + Math.round(s.tempo) + ' BPM'
        + ' · Key: ' + (kl || KEY_FEELS[s.key] || 'any') + (ARRANGEMENTS[s.arrangement] ? ' · Arrangement: ' + ARRANGEMENTS[s.arrangement] : ''),
      'Instrumental loop: no vocals.'];
    if (bands.length) notes.push('Bands named for Suno: ' + bands.join(', ') + '. Not used for Lyria.');
    const sec = h => '## ' + h + '\n\n\n';
    return '---\n' + set.map(([k, v]) => k + ': ' + (v === '' ? '' : fmVal(v))).join('\n') + '\n---\n\n# Song spec\n\n'
      + ['Idea', 'Idea structure', 'Reference (never send to Suno)', 'Analysis', 'Style', 'Negative style', 'Structure', 'Stems', 'Lyrics'].map(sec).join('')
      + '## Sound\n' + sound + '\n\n## Notes\n' + notes.join('\n') + '\n';
  }

  function slug(s, max) {
    return String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max || 48).replace(/-+$/, '') || 'mix';
  }

  const api = { MOODS, KEY_FEELS, KEY_ROOTS, MODES, keyClause, keyLabel, ARRANGEMENTS, STEM_ROLES, VOCAL_ROLE, VOICE, rolesFor, vocalStyle, setVoice, voiceIn, energyWord, index, bpmGap, pairClash, mixClash,
    clashWeight, setK: k => { K = k; }, rng, surprise, defaultTempo, instrumentsFor, composePrompt, aceTags, aceRolePrompt, specKey, rolePromptFrom, soundText, soundSpec, bandList, bandClause, slug };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Mix = api;
})(typeof self !== 'undefined' ? self : this);
