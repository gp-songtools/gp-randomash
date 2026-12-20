# Randomash: notes for Claude

- **What it is**: static genre blender for Google's Lyria 3 (Gemini API), hosted on GitHub Pages at `gp-songtools.github.io/gp-randomash/`. No server, no build step, no package manager.
- **Directory map**
  - `index.html`, `styles.css`, `app.js`: page, styles, UI (picker, controls, prompt, generation, players, history, balance)
  - `mix.js`: genre index, pair clash, Surprise me, prompt template; UMD, also runs in Node
  - `lyria.js`: API client; the `LYRIA` object at the top is the one place for model IDs (`LENGTHS`: clip, full song and `song4`, with 404 fallbacks), prices, endpoint and retries. Lyria 3 uses `generateContent`; `song4` (`api: 'interactions'`) goes to `generate4`: `POST interactions` with `requestBody4` (`{model: 'lyria-4', input, background: true, response_format: {type: 'audio', mime_type: 'audio/mp3'}}` plus `previous_interaction_id` for an edit; no `Api-Revision` header: Google's CORS preflight refuses it from a browser, so every Lyria 4 call failed with "Failed to fetch"), never retried (each is billed), then `GET interactions/{id}` every `POLL_MS` (retried on network errors and 5xx) until `completed` (audio base64 in `steps[].content[]`), `failed` or `cancelled`; Cancel sends `POST interactions/{id}/cancel`. The live API refuses `audio/mpeg` (2026-12-19). Lyria 4 has no seed (`seedSent: false`). Docs: aistudio.google.com/docs/music-generation
  - `similar.js`: Songs like this mix. Gemini (newest Flash text model, key in the header) names seed songs that already blend the genres; `find_similar_tracks` on MusicAtlas through the GP Blueprint CORS proxy (`SIM.MCP_URL`, accepts gp-songtools.github.io), plain-fetch MCP client, one call at a time, one retry; `merge` ranks songs found from more seeds first. Also ListenBrainz `lb-radio/tags` (AND of the genre tags, `TAG_ALIASES` for names with no MusicBrainz tag, 3 popularity bands per search, `metadata/recording` for names; no key, CORS open, 30 requests per 10 s): song and artist tags rank first, album tags only when an artist has 2+ hits (compilations), medleys dropped, max 2 per artist id; `combine` puts both-source and multi-seed songs first. UMD, pure parts run in Node
  - `ace.js`: ACE-Step pod client (UMD, also runs in Node); the `ACE` object at the top holds duration limits, LM model, polling and retry settings, `podOrigin` is the only address check
  - `flash.js`: ACE Music v1 Flash client (UMD, also runs in Node): `FLASH` config at the top (duration, polling, text limit 4096), `origin` is the only address check, `requestBody` is the whitelisted body for `POST /api/sessions`, `generate` polls `/api/sessions/{id}/events` then downloads `/mp3`
  - `store.js`: IndexedDB `randomash` (stores `runs`, `audio`, `meta`), optional output folder, history.json import/export
  - `split.html`: bridge that runs gp-master's stem splitter via `<base href="../gp-master/">`
  - `genres.json`: 138 genres in 14 families (bpm, energy, acoustic, clash, instruments, optional label and vocals; families have `near` and a default `vocals`)
  - `tools/dry-run.js`: prints Surprise me prompts with no API calls
  - `CHANGELOG.md` (user-facing changes by date) and `changelog.html` (renders it in the browser; edit only the `.md`)
- **Commands**
  - Serve (needs gp-master beside it for the splitter): from a folder holding both repos, `python3 -m http.server 8000`, then open `http://localhost:8000/gp-randomash/`
  - Syntax check: `for f in app.js mix.js lyria.js ace.js flash.js store.js similar.js tools/dry-run.js; do node --check $f; done`
  - Validate genres: `node -e "JSON.parse(require('fs').readFileSync('genres.json'))"`
  - Prompt review: `node tools/dry-run.js 5`
  - Browser tests: Playwright with `page.route('https://generativelanguage.googleapis.com/**')` mocks; never make real Lyria calls in tests
- **Rules**
  - Real Lyria calls cost money: never make one without the owner's go-ahead; Dry run stays on by default
  - API key lives only in the browser (memory, or `randomash.key.v1` when Remember is ticked); send it only in the `x-goog-api-key` header, never in a URL, log, error text or commit
  - Prompts: US English, never name real artists or imitate voices. One exception, Suno only: **Bands to mash** (`S.bands`, saved in `randomash.ui.v1`; `Mix.bandList`/`bandClause`) leads the downloaded loop spec's Sound with "in the style of …" / "a mash-up of the styles of …" (owner's choice 2026-12-19, after Suno accepted Radiohead and Nirvana in custom styles). Never in Lyria, ACE-Step or Flash prompts, history or chips
  - Vocals are off by default ("instrumental"); with Vocals on the prompt uses the primary genre's style (genre `vocals` in genres.json, else the family's `vocals`, else "with vocals"). Every style starts with "with", contains "vocal" and has no commas: `VOICE_RE` in mix.js relies on it to find and swap the clause, stems add a vocals-only part and gp-master also splits vocals; instrument stems always stay instrumental
  - localStorage keys: `randomash.ui.v1`, `randomash.key.v1`, `randomash.balance.v1`, `randomash.acekey.v1` (pod key, only when Remember is ticked), `randomash.ace.v1` ({url, model, steps}, never the key), `randomash.flashkey.v1` (Flash key, only when Remember is ticked), `randomash.flash.v1` ({url}, never the key); don't change a key's format without migrating it
  - ACE-Step pod key: sent only as an `Authorization: Bearer` header, only to an address `Ace.podOrigin` approves (RunPod proxy over https, or localhost); `ace.js` enforces this in every request, not just the UI. Never in a URL, log, error text or commit
  - ACE-Step tests mock the pod with `page.route('https://*.proxy.runpod.net/**')`; never call a real pod in tests
  - Flash engine (third engine, "Flash · your pod"; the owner's RunPod pod behind a small key-checking proxy, written separately in `tools/flash-proxy.py`): the Flash key is sent only as an `Authorization: Bearer` header, only to an origin `Flash.origin` approves (RunPod proxy over https, or localhost), enforced in every request in `flash.js`; never in a URL, log, error text or commit. `POST /api/sessions` is never retried (a retry could start a second song); GETs retry on network errors and 5xx. Description + lyrics max 4096 characters (UI blocks Generate, `Flash.generate` checks too). Lyrics go only to the full mix and the vocals part; instrument stems are instrumental; Vocals ticked with empty lyrics is an instrumental. The Flash description is the Lyria sentence with `lengthText: null` (no length clause); the duration is its own field. Flash tests mock `page.route('https://*.proxy.runpod.net/**')` (Flash paths start with `/api/`); never call a real pod. The Lyria balance is never charged or checked for Flash runs. ACE-Step stays until the owner says to remove it
  - The Lyria balance is never charged or checked for ACE-Step runs; ACE-Step is instrumental only (Vocals hidden, `S.vocals` kept for switching back)
  - ACE-Step LoRA switch (owner's handoff): the LoRA is one server-wide setting on the pod. On every ACE-Step Generate, read `GET /v1/lora/status` first (`loraPlanForRun`), then right before EACH song (inside `Ace.generate`, so stems toggle before each part) send `/v1/lora/scale` (only when on) and `/v1/lora/toggle`; runs stay one at a time so no toggle is sent while a song is in progress. If setting it fails, never send the song. The trigger word is added/removed only in the SENT prompt (`Ace.withTrigger`), never in the text box. The switch starts from the pod's real state on open; greyed out when `lora_loaded` is false, disabled when the pod can't be reached. LoRA name, adapter and trigger live only in `ACE.LORAS`; loading the LoRA is the pod's job (the owner removed the Load LoRA button) (a picker for more LoRAs can come later). Randomash talks to the pod directly from the browser (owner's choice), not through a Worker. ACE-Step loads its model lazily (unless the pod sets `ACESTEP_NO_INIT=false`): until the first song every `/v1/lora/*` route answers 500 "Model not initialized"; then the switch shows `notinit`, a song with the switch off is sent with no LoRA requests (it loads the model), with it on nothing is sent, and the state is re-read after every run. `/v1/lora/status` is never retried
  - Balance is an estimate (amount entered minus the chosen length's `costUsd` per returned clip); kept apart from history so deleting runs never refunds
  - Heard before (`heard`, `mixChanged`, `playMatch` in app.js): a match is a past run with the same SET of genres (`genreKey`, order-insensitive) and a stored `mix` file; random pick, Another avoids the last one; starts 500 ms after the set changes; never on page load (`heard.key` set before the first render) or on `restoreRun`; stopped on mix change, Generate and when another player takes `playing`. `S.autoMatch` (default on) is saved in `randomash.ui.v1`
  - Trim runs entirely in the browser (Web Audio decode, WAV export); it must never call the API
  - Similar songs: previews only through Spotify's (`open.spotify.com/embed/track/<id>`) or YouTube's embed, created on click, one at a time; never play or link MusicAtlas `audio_path`. Seed songs name real artists, which is fine because they never go to Lyria
  - Each similar song's **Blueprint** link opens `../gp-blueprint/?artist=&song=&youtube=&from=randomash` (`links()` in similar.js); GP Blueprint's `linkInputs` reads those names, so change both together
  - Lyria 4 stems (`isL4()` in app.js): with Stems ticked and not the splitter, `buildCalls` makes the mix, then one call per role whose prompt is `Lyria.ISOLATE[role]`, sent with `previousId` = the mix's interaction id, so the parts are isolated from that same recording and line up. No mix (refused or failed) means the parts are skipped (`NO_MIX`), not billed. Interaction ids are kept in `run.lyriaIds` (Google keeps them 55 days). Tests mock `POST/GET https://generativelanguage.googleapis.com/v1beta/interactions*`
  - Requests stay sequential; retries only for transient errors, never for an empty prepay balance (402/429 "prepayment credits are depleted")
  - Match the gp-master palette and font; colors only via CSS vars on `:root` with the dark-mode overrides
  - Do not modify `gp-songtools/gp-master` without asking the owner; Randomash uses its files as published
  - No limit on genres per family (owner's decision); don't pad or trim families to a size
  - Genre `name` is the full term used in prompts, history and the mix bar; optional `label` is the shorter chip text inside its family (e.g. "thrash" under Metal); search matches both
  - Update `README.md` when a user-facing feature is added or renamed
  - Add a `CHANGELOG.md` entry in the same commit as every user-facing change: today's date heading (reuse it if already at the top), Added / Changed / Fixed, plain user wording
  - `index.html` and `changelog.html` end with the Cloudflare Web Analytics snippet (same token as all GP Song Tools); `split.html` is a hidden iframe and has none (it would double-count visits)
  - The tab icon uses teal dice; the footer links to Changelog, the suite Privacy & credits page and the tools menu
  - Privacy & credits live on the suite page `gp-songtools.github.io/toolsmenu/privacy.html` (repo `gp-songtools/toolsmenu`); update it and README "Privacy & credits" when changing what is sent, stored or credited
  - Genre chips show a prompt-contribution popup (`chipTip` in app.js) that must mirror `Mix.composePrompt` and `instrumentsFor`; update both together
  - Every field gets an ⓘ: `<button type="button" class="info" data-info="key">` plus an `INFO[key]` entry (title, explanation) in `app.js`; keep the text in step when a field's behavior changes
- **Git**
  - Pushing directly to `main` is allowed (owner's instruction); fetch first and push only as a fast-forward
  - Never force-push `main`; if it has diverged, stop and ask
  - Run the syntax checks before every push

# Multi-Agent Delegation Rules
When acting as the primary session (Opus), operate as a **Tech Lead and Architect**. Conserve primary context and rate limits by delegating execution work to specialized subagents whenever possible.
## Available Subagents
1. **`haiku-helper` (Fast Scout & Clerk)**
- **When to delegate:** File discovery, searching across the codebase (`Grep`/`Glob`), checking git status or commit logs, reading configuration files, and summarizing documentation.
- **Constraint:** Read-only tasks. Do not ask `haiku-helper` to write or edit code.
2. **`sonnet-worker` (Builder & Tester)**
- **When to delegate:** Implementing features from a finalized specification, writing unit or integration tests, refactoring isolated modules, fixing localized bugs, and running test/build suites.
- **Constraint:** Always provide clear requirements, target file paths, and expected behavior when invoking `sonnet-worker`.
## Orchestration Workflow
1. **Explore First:** Before planning changes, dispatch `haiku-helper` to locate relevant files and summarize existing patterns.
2. **Design & Plan:** Synthesize the findings in the main session and outline the architectural plan or edge cases.
3. **Delegate Implementation:** Hand off well-scoped coding, refactoring, and test-writing tasks to `sonnet-worker`. You may launch multiple `sonnet-worker` instances in parallel for independent modules.
4. **Review & Verify:** Inspect the changes made by `sonnet-worker` (or have `haiku-helper` summarize `git diff`) to ensure architectural alignment before concluding the task.
