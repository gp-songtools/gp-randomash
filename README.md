# Randomash

A genre blender for Google's **Lyria 3** and **Lyria 4** music models, and for **ACE-Step 1.5** and **ACE Music v1 Flash** running on your own RunPod pod. Pick genres from a large list, shape them with a few controls, watch the Lyria prompt update live, and generate 30-second clips or full songs. Stems are optional, and results can be trimmed into loops. The app runs entirely in the browser, with no server and no build step, so it can be hosted on GitHub Pages.

## Setup

### On GitHub Pages

1. In the repository on GitHub, open **Settings → Pages**, set **Source** to *Deploy from a branch*, and choose `main` and `/ (root)`.
2. Open `https://gp-songtools.github.io/gp-randomash/`.
3. Click **API keys & settings**, paste a Gemini API key, and tick **Remember** if you want it kept in this browser.

### Locally

Any static server works. To use the gp-master stem splitter locally as well, serve a folder that holds **both** repos side by side, so the layout matches GitHub Pages:

```bash
cd ~/code            # contains gp-randomash/ and gp-master/
python3 -m http.server 8000
```

Then open `http://localhost:8000/gp-randomash/`. Opening `index.html` straight from disk does not work, because browsers block `fetch` and workers on `file://`.

### API key

- Get a key at Google AI Studio. Lyria models have no free tier, so billing must be enabled.
- The key lives only in your browser. It is held in memory, or in localStorage if **Remember** is ticked. It is sent only to `generativelanguage.googleapis.com`, in the `x-goog-api-key` header. It is never committed and never appears in a URL.
- Because the page is public, **restrict the key** in Google Cloud Console. Set the API restriction to *Generative Language API*, and the application restriction to *HTTP referrers*: `https://gp-songtools.github.io/*` and `http://localhost:8000/*`.

### ACE-Step (your own pod)

ACE-Step 1.5 is the second engine. It runs on a RunPod pod you control, so there is no per-clip charge (RunPod bills the pod by the hour while it runs).

1. Start the pod and its ACE-Step API server (port 8000).
2. Under **API keys & settings → ACE-Step pod**, enter the **pod address**, like `https://<pod-id>-8000.proxy.runpod.net` (or `http://localhost:8000` for a pod on your own computer). Only RunPod proxy addresses and localhost are accepted.
3. Paste the **pod API key**. It is in `/workspace/.ace_env` on the pod. Tick **Remember on this device** to keep it in this browser (`randomash.acekey.v1`); the address, model and steps are saved without the key (`randomash.ace.v1`).
4. Press **Check pod**. It shows whether the pod is online and which models are loaded, and fills the **Model** menu. Leave the model on *Pod default*, or pick one (for example `acestep-v15-xl-sft` at 50 steps, or `acestep-v15-xl-turbo` at 8). **Steps** left blank means 8 for turbo models and 50 for the others; with *Pod default*, Randomash asks the pod for its default model when the page opens (and before Generate if it still doesn't know), so an xl-turbo pod gets 8 without pressing Check pod. The Steps box shows what auto will send.
5. Choose **ACE-Step · your pod** in the **Engine** switch above Generate.

**Allow this website on the pod (CORS).** The pod only accepts browser requests from `localhost` and `127.0.0.1`. Randomash on localhost works with no setup. For the GitHub Pages site, run this once in the ACE-Step folder on the pod and restart the API server (the settings panel has a copy button):

```bash
sed -i 's#allow_origins=\["null", "http://localhost", "http://127.0.0.1"\]#allow_origins=["null", "http://localhost", "http://127.0.0.1", "https://gp-songtools.github.io"]#' acestep/api/route_setup.py
```

Redo it if the pod's code is replaced or the pod is rebuilt. Until then the page shows that the pod is blocking this site.

**What is sent where.** The pod key goes only to the pod address, in an `Authorization: Bearer` header, and only if the address is a RunPod proxy or localhost. The request (style tags, duration, seed, BPM, key, model, steps) goes to `POST <pod>/release_task`; the page then asks `POST <pod>/query_result` every 3 seconds and downloads the finished MP3 from the pod. Nothing goes to Google. The Lyria prepay balance is never charged or checked for ACE-Step runs.

**What differs from Lyria.**
- **Duration** is a slider from 10 seconds to 10 minutes (the Length control is for Lyria).
- The prompt becomes **ACE-Step tags**: comma-separated styles, instruments and mood. Tempo and key travel in their own fields, not in the tags.
- There are **no vocals**: ACE-Step tracks are always instrumental, so the Vocals option is hidden (your tick returns when you switch back to Lyria).
- **Stems** still work (four separate pod runs: drums, bass, chords and pads, melody), and so does the gp-master splitter.
- Switching engine rebuilds the prompt; edits made for the other engine are dropped.
- **Download song spec (loop)** for Suno keeps working and uses the Lyria-style sentence.

**LoRA switch (style add-on).** If your pod's start script loads a LoRA, a **LoRA: Alt rock** switch appears under Duration.
- **It's one setting for the whole pod, not per song.** On every Generate, Randomash reads the pod's LoRA state, then sets the strength (only when on, `POST /v1/lora/scale`) and the switch (`POST /v1/lora/toggle`) right before each song is submitted. Stems are four songs, so this happens before each one. Runs go one at a time, so no other toggle is sent until a song has finished. If setting the LoRA fails, the song is not sent and the error is shown.
- **Trigger word.** While the switch is on, the LoRA's trigger word (`roti-4ltrntv` for Alt rock) is put at the start of the prompt that is sent; while it's off, it is taken out. Only the sent prompt changes, never your text box; a note under the prompt box says what is added or left out.
- **Strength** is a slider from 0 to 1 (default 1), shown only while the switch is on.
- **The switch starts from the pod's real state** (`GET /v1/lora/status`) when the page opens, when you switch to ACE-Step, after Check pod, and when you change the pod address or key. It's greyed out with "LoRA not loaded on server" when the pod was started without the LoRA, and disabled with "The server isn't reachable" when the pod doesn't answer. With no LoRA loaded and the switch off, songs are sent without any LoRA requests.
- **ACE-Step loads its model on the first song** unless the pod is started with `ACESTEP_NO_INIT=false`. Until then every LoRA request gets HTTP 500 "Model not initialized", and the switch says the pod hasn't loaded its model yet. With the switch off, Generate still sends the song (with no LoRA requests), which loads the model; the switch is checked again after every run. With it on, nothing is sent. A LoRA that the pod's start script loads at start-up also needs the model loaded first, so set `ACESTEP_NO_INIT=false` on the pod, or load the LoRA after the first song.
- The LoRA's name, adapter name, trigger word and folder on the pod live in one place, `ACE.LORAS` at the top of `ace.js`, so more LoRAs can be added later as a picker.
- Dry run shows the LoRA requests along with the song request. History records whether the LoRA was on and at what strength, and restoring a run sets the switch to match; it reaches the pod on the next Generate.

### Flash (your own pod)

ACE Music v1 Flash is the third engine. It runs on your own RunPod pod, so there is no per-clip charge (RunPod bills the pod by the hour while it runs), and it can sing: give it lyrics and it sets them to music. Randomash talks to a small proxy on the pod that checks a key and forwards to Flash's local service. The setup steps (installing Flash, starting the service and the proxy) are in [docs/flash-pod-setup.md](docs/flash-pod-setup.md). ACE-Step stays available beside it.

1. Start the pod, Flash's service and the proxy (port 8002).
2. Under **API keys & settings → Flash (ACE Music v1)**, enter the **Flash address**, like `https://<pod-id>-8002.proxy.runpod.net` (or `http://localhost:8002` for a pod on your own computer), and the **Flash key**. Tick **Remember on this device** to keep the key in this browser. Only RunPod proxy addresses and localhost are accepted.
3. Press **Check Flash** to see that it is online. It shows whether Flash is ready, still warming up (the first start after installing can take up to 20 minutes) or failed to load its models.
4. Choose **Flash · your pod** in the **Engine** switch above Generate.

- **Duration** is a slider from 10 seconds to 10 minutes (the Lyria Length control is hidden). The page renders the whole song, then plays it.
- **The description** is the Lyria sentence without the length wording (shown under **Flash description**); tempo, key, duration and seed go in their own fields.
- **Vocals and lyrics.** Tick **Vocals** and a **Lyrics** box appears. Flash sings only what you write, in any of about 30 languages; use section tags such as `[Verse 1]`, `[Chorus]` or `[Chorus - Full Band]`. With Vocals ticked but no lyrics, the song is an instrumental (a note says so). Description and lyrics together can be at most 4096 characters; a live count is shown and Generate is blocked above the limit.
- **Stems** work as with the other engines: separate drums, bass, chords and pads, and melody songs (lyrics are never sent with these), plus a vocals-only part with your lyrics when vocals are on. The gp-master splitter option works too.
- Trim, History, Heard before and Dry run all work; history shows runs as "Flash · 1:30", plus "vocals" when sung, and restoring one brings back the engine, duration, vocals and lyrics.
- **What is sent where.** The key goes only to the Flash address, in an `Authorization: Bearer` header, and only if the address is a RunPod proxy or localhost. The description, lyrics, duration, seed, BPM and key go to `POST <address>/api/sessions`; the page then asks `GET /api/sessions/{id}/events` every 1.5 seconds and downloads the finished MP3 from `/api/sessions/{id}/mp3`. Cancel asks Flash to stop the song. Nothing goes to Google. The Lyria prepay balance is never charged or checked for Flash runs. Your lyrics are also saved in this browser with your other settings.

### Dry run (start here)

**Dry run** is on by default. It shows the exact request (endpoint, body, seed) and the cost a live run would incur, and calls nothing. Turn it off in the header when you're ready for real generations. Adding `?dry=1` to the URL forces it on.

To review the prompt variety from a terminal (Node 20+), run:

```bash
node tools/dry-run.js 5
```

## The page, described

**Example blend.** Select **Try this blend** to load deep house and neo-soul into the current mix and see the composed Lyria prompt. Loading the blend does not generate audio.

**Header.** It has the app name, the **Dry run** switch, and **API keys & settings**. That button opens the settings panel: the Gemini key field with Show, Forget and Remember, the output-folder chooser, the model IDs with their estimated prices, the ACE-Step pod block and the Flash block. A small dot on the button means the selected engine has no key yet.

**Field help.** Every field has a small ⓘ next to its label. Hover over it, or tab to it with the keyboard, for a short explanation of what the field does and how it affects the prompt or the cost. On a phone, tap ⓘ to open the explanation and tap again, or anywhere else, to close it.

**Prepay balance.** Google offers no API to read your Gemini prepay balance, so in **Settings** you type in the figure AI Studio shows (Billing). The app then subtracts its estimated cost for each clip Lyria returns; refused prompts and errors aren't counted. A badge in the Current mix bar, which stays pinned at the top as you scroll, shows roughly what's left (or **Set balance** until you enter one). It turns amber below about 10 clips and red at zero, and you can click it to update the figure. If a run would take the estimate below zero, Generate asks before going ahead. The figure is stored only in your browser, so visitors never see it, and it's an estimate, so re-enter the real number now and then. If the balance really is empty, Google refuses the call and the app says so instead of retrying.

**Current mix** (sticks to the top while you scroll). Your selected genres appear as chips in the order you clicked them. The first is labeled *primary* and the rest *secondary*. Each chip has **×** to remove it, and secondaries have **↑** to make them primary. A badge shows the mix's average **clash** score: *smooth* below 0.4, *interesting* from 0.4 to 0.7, *chaotic* above 0.7. With more than four genres, a warning says the prompt is likely to turn muddy. **🎲 Surprise me** picks 2–3 genres, weighted toward a clash between 0.4 and 0.7. **Clear** empties the mix.

**Genre picker.** It holds 138 genres in 14 collapsible families: Electronic; Hip-hop and R&B; Rock; Metal; Jazz and blues; Folk and country; Latin and Caribbean; African; Asian; Middle Eastern and Balkan; Classical and film; Pop and dance; World fusion; Ambient and experimental. Each genre is a toggle chip. Inside the Rock and Metal families, chips drop the redundant word ("thrash" under Metal, "math" under Rock); the current-mix bar, prompts and history always use the full name ("thrash metal"), and search finds either. Hover over a chip (or tab to it) for a popup showing exactly what it adds to the prompt: as primary, its wording, tempo and instruments; as secondary, its "blended with … elements" phrase and the instrument it brings. A selected chip is filled and shows its position in the mix, and each family heading shows how many of its genres are selected. The search box filters chips as you type and opens matching families. **Enter** adds the first match and **Esc** clears the search.

**Shape.**
- **Tempo** is a BPM slider. It resets to the middle of the primary genre's typical range, which is shown underneath, when the primary changes.
- **Energy** runs from low to high.
- **Mood** has 16 options.
- **Key** has two parts:
  - The feel: major, minor, modal or ambiguous.
  - A key menu: **Any key (Lyria chooses)**, or one of the 12 keys.
  - With **Modal**, a mode menu appears: **Any mode**, or one of the seven modes, brightest to darkest. Each has a one-word mood: Lydian (dreamy), Ionian (bright), Mixolydian (bluesy), Dorian (soulful), Aeolian (melancholic), Phrygian (tense), Locrian (unstable). The prompt then says, e.g., "in C-sharp Dorian mode", or "in the Dorian mode" with no key chosen.
  - A chosen key is spelled as musicians would for that scale and written out in words, e.g. "in D-flat major", "in C-sharp minor", "with modal harmony centered on D".
  - In stems mode every part gets the same key.
- **Arrangement** is none, build-up, drop, stripped-down or loop-friendly.
- **Seed** is a number with a 🎲 button. The seed sets the model's dice roll, not the style; the style comes from the prompt. Tick **New random seed for each generation** for a different track each time from the same recipe. Untick it, or type a seed, to lock it: the same prompt and seed should give the same track again, so you can change one setting and hear just that change. How exactly Lyria honors a seed isn't documented.

**Lyria prompt.** This is the composed prompt, built from:

> {Mood} {primary} track blended with {secondaries} elements, {tempo} BPM, {energy} energy, {key feel}, featuring {instruments}, {arrangement}, {voice}, {length}, clean stereo mix.

{voice} is "instrumental", or "with vocals" when **Vocals** is ticked. {length} is "30 seconds" for a clip, or "full-length song with a clear intro and ending" for a full song.

The text is editable. Once you edit it, a badge changes from *live* to *edited* and live updates pause until you click **Reset to composed prompt**. Prompts are US English and never name artists.

**Generate.**
- **Length**: **Clip** (30 seconds, about $0.04), **Full song** (about 2–3 minutes, about $0.08) or **Lyria 4 song** (up to 5 minutes, $0.10; the prompt asks for about 3). You pay per generation, not per second. Full songs have no exact-length setting. Lyria 4 has no seed, and a song takes a few minutes: Randomash starts it, then checks every 5 seconds until it's ready (Cancel stops it at Google too).
- **Vocals** makes Lyria sing lyrics it writes itself (in English). Instead of "instrumental", the prompt names the **primary genre's vocal style**: "with deep guttural growled vocals" (death metal), "with rhythmic rapped vocals" (boom bap), "with toasting dancehall deejay vocals", "with scat-sung vocals" (bebop), "with chopped processed vocal hooks" (most electronic), and so on. Each family has a default style and many genres have their own; hover over a genre chip to see its style. Lyrics the model returns show as the *Model note*. Describe the voice generically, never as a real singer.
- **Stems** switches to four separate generations: drums only, bass only, chords and pads only, and melody only, plus a fifth, vocals only (a cappella), when Vocals is ticked. The instrument parts stay instrumental. They share tempo, key feel and seed. Being separate generations, they may not line up perfectly. **With Lyria 4 song** it works differently: Lyria 4 makes the full mix, then isolates each part from that mix (each part is an edit of the mix: "Isolate only the drum kit and percussion." and so on), so the parts line up with the mix and each other. That's $0.10 for the mix plus $0.10 per part. If the mix is refused, the parts are skipped.
- **Use the gp-master stem splitter instead** (shown under Stems) generates one mix and then splits it in your browser into drums, bass and *other* (chords and melody). The split is done by [gp-master](https://github.com/gp-songtools/gp-master)'s own splitter, which downloads about 60 MB of models the first time.
- The estimated cost is shown next to the button before every call.
- **Download song spec (loop)** saves `<genres>-loop.songspec.md`, a [GP Song Tools song spec](https://github.com/gp-songtools/toolsmenu/blob/main/songspec/SPEC.md) for a Suno loop, laid out like the blank loop template: `request: sound`, `loop: true`, `instrumental: true`, the tempo as `bpm` and, for a major or minor key, `key` (e.g. `C# minor`). Its **Sound** section is the prompt above (edited or not) with any vocal wording replaced by "instrumental" and the Lyria length wording removed, up to Suno's 500 characters; **Notes** lists the genres and settings. It is always instrumental, whatever **Vocals** says. **Bands to mash (Suno only)** under the button takes up to four band or artist names, separated by commas: they lead the Sound section as "in the style of …" or "a mash-up of the styles of … and …", the rest of the description is shortened to stay within 500 characters, and Notes lists them. Suno accepts many band names and leans into their sound, but refuses some (Deftones, Metallica and Daft Punk in a December 2026 test), and one refused name fails the loop, so one or two bands work best; Spec to Suno says which name was refused and offers to send again without it; Lyria, ACE-Step and Flash prompts never include them. Open it in [Spec to Suno](https://gp-songtools.github.io/toolsmenu/songspec/spec-to-suno/) or hand it to Claude. It's made in your browser and costs nothing.
- While a run is in progress, a spinner and status line show which clip is being generated and any retries. **Generate** is disabled and **Cancel** appears.

**Result.** Each clip gets a player: play/pause, a waveform that fills in as it plays (click to seek), elapsed and total time, and a download link. If the model returns text with the audio, it is shown as a *Model note*.

**Measured.** Under each player, Randomash measures the clip in your browser (free, nothing is sent): its tempo, the time of its first downbeat and its key, each against what you asked for. A tempo more than 3% off, or a different key, shows in red; half or double time and the relative major or minor are named as such. Drum-only parts skip the key. A clip with no steady beat (ambient pads, a cappella) says so. The tempo comes from the drum and note onsets, fitted to a straight beat grid; the downbeat is the beat where the kick and bass hit hardest and the chords change; the key compares the notes the clip uses with the 24 major and minor key profiles (Krumhansl–Kessler), with extra weight on the bass. It's a measurement, so trust your ears when it and the music disagree.

The same line shows **loudness** (integrated LUFS, EBU R128 / ITU BS.1770, the scale streaming services use), the **true peak** in dBTP (the highest level between samples too, measured at 4× oversampling) and any **clipped samples** (at full scale). A true peak over 0 dBTP, or any clipping, shows in red: that audio may distort when it's converted to MP3 or AAC.

**Trim.** Drag across any waveform, or click **✂ Trim**, to pick a region.
- Start and end snap to bars or beats on the clip's **measured beat grid**: its measured tempo (in the octave you asked for) counted from its first downbeat. Opening Trim selects four bars from that downbeat. If no steady beat was found, snapping uses the run's tempo from 0:00 instead. Check by ear either way. You can also turn snapping off and type exact times.
- **Seamless loop** (on by default) makes the cut wrap without a click: its last 24 ms are crossfaded into the audio just before the start, with complementary raised-cosine curves (the two always add up to full level). The join sits just before beat 1, so the downbeat itself is untouched and the loop sounds the same every time round. Untick it for a plain one-shot cut with 3 ms fades at the edges. At the very start of a clip, where there's nothing before the start, the first 24 ms are crossfaded with the audio just after the end instead.
- **Loop region** plays the selection on repeat, exactly as Save would write it.
- **Match loudness (−14 LUFS)** (off by default) turns the saved cut up or down to −14 LUFS, but never so far that its true peak goes over −1 dBTP, so cuts and stems you layer later sit at about the same level. The change in dB is added to the cut's name.
- **Save trimmed WAV** adds the cut to the same run, in history and in the output folder.
- Trimming happens in the browser and costs nothing, but the full clip was still billed.

**Refusals.** If the safety filter blocks a prompt, the refusal message appears in a red box under the Generate button and the page stays usable. In stems mode, the remaining parts still run.

**Songs like this mix.** **Find similar songs** looks for released songs that sound like your blend, from two sources. First, [ListenBrainz](https://listenbrainz.org/) lists songs that the [MusicBrainz](https://musicbrainz.org/) community has tagged with every genre in your mix (with three or more genres and few hits, the first genre paired with each other one). Tags on the song itself and on its artist count most; album tags count only when several songs from that artist's album turn up, because many-genre compilations would otherwise flood the list. It needs no key, so it also works without a Gemini key; songs from it show a *ListenBrainz* label and link to Spotify and YouTube searches and to MusicBrainz. Then Gemini (with your key; one small text request, not Lyria, and it runs even with Dry run on) names a few real songs that already mix your genres. Those seed songs are shown as chips; then [MusicAtlas](https://musicatlas.ai/) finds songs near each one, one search at a time. The results are merged: songs found by both sources (*both*) or near more than one seed come first, then MusicAtlas and ListenBrainz songs alternate; similarity is loose, so treat them as nearby rather than exact. **Preview** opens Spotify's own player for that song (a 30-second clip, or the whole song if you're signed in to Spotify in this browser), or YouTube's when there's no Spotify link; nothing loads until you click, and only one player is open at a time. Each row also links out to Spotify or YouTube, and **Blueprint** opens [GP Blueprint](https://gp-songtools.github.io/gp-blueprint/) with that song's artist, title and YouTube link filled in: Blueprint analyses the real recording (MusicAtlas measures it, Gemini listens to it) and writes a Suno and Mozart AI kit from it. Pick a song found near two or more seeds for the closest match to your blend. A seed MusicAtlas hasn't analysed yet shows *0 found*; try again in about a minute.

**Heard before.** When the genres in your mix match a run you've already made (the same set of genres, in any order; mood, tempo and the rest don't count), one of that run's saved full-mix clips plays in a slim row under Current mix, half a second after you stop changing the selection. With several matching runs it picks one at random; **Another** plays a different one, **Stop** closes it. It stops when the mix changes, when you press Generate, or when another player starts, and it never starts by itself on page load or when you restore a run from History. Only clips stored in this browser count (not stems or trims). **Auto-play matches** in the History panel turns it off.

**History** (right-hand panel on wide screens, below the main column on phones). Past runs are listed newest first, each with a ☆ star toggle, a 1–5 rating, the genres, time, mood, tempo, mode and seed. **★ only** filters the list to starred runs. Clicking a run restores its genres, controls, seed (locked) and any edited prompt, ready to tweak and regenerate. **Clips, prompt and notes** expands the run's players, its exact prompt and a notes box. **Export history.json** and **Import** move history between browsers; audio stays in the browser where it was made.

## Edit a Lyria 4 song

Every Lyria 4 song has an **Edit** button, in History and under the current result. It opens an edit panel for that version: type what to change in plain English, or start from **Replace a part**, **Extend the end**, **Add an intro**, **Change lyrics** or **Restyle** (the starters fill the box with wording you can edit). If the song's plan names its sections, they show as chips; click one to put its name in the text. Lyria 4 keeps what you didn't ask to change and returns a new song.

- **Cost**: $0.10 per edit, shown before you send. It comes off the balance estimate when the edit succeeds. With Dry run on, the request is shown and nothing is sent.
- **55 days**: Google keeps a Lyria 4 song for 55 days from when that version was made. After that, Edit is greyed out with a note.
- **Versions**: edits are grouped under the original in History (v1 = original, then v2, v3…). You can edit any version, which branches from it. Deleting the original keeps its versions together.
- **Stems from this version**: in the panel, isolate drums, bass, chords and pads, melody (and vocals if the song has them) from that exact version, $0.10 each.
- Only Lyria 4 songs can be edited, not Lyria 3, ACE-Step or Flash runs. The request is never retried automatically, so a network error can't double-charge you.

## Where files go

Every run is stored in this browser's IndexedDB: the history entry plus the audio. Clips are always available from the download links.

In **Chrome or Edge** you can also click **Choose folder…** in settings. After that, every run is written to:

```
<your folder>/
├── history.json
└── output/
    └── 20261113-143005-123_house-dub-reggae/
        ├── mix.mp3
        ├── drums.mp3 … (stems mode)
        └── split-drums.wav … (gp-master split)
```

`history.json` is rewritten after every change (new run, star, rating, note). Each run records: `id`, `timestamp`, `genres` and `genreNames` (in selection order), `sliders` (tempo, energy, mood, key, arrangement), `prompt`, `promptEdited`, `seed`, `seedSent`, `model`, `mode`, `files` (role, label, path, MIME type, size, the exact prompt for that file), `refusals`, `modelText`, `estCostUsd`, `rating`, `starred` and `notes`.

## Configuration

Everything about the API lives at the top of `lyria.js` in `LYRIA`:

| Setting | Default | Notes |
| --- | --- | --- |
| `LENGTHS.clip` | `lyria-3-clip-preview`, $0.04 | 30-second clips. |
| `LENGTHS.full` | `lyria-3.5`, then `lyria-3-pro-preview`, $0.08 | Full songs. If Google answers "model not found" (404), the next ID is tried and remembered for the session. |
| `DEFAULT_LENGTH` | `clip` | Length chosen on first visit. |
| `MAX_RETRIES` | `3` | For 408/429/5xx and network errors, with exponential backoff (1.5 s, 3 s, 6 s, or the server's `Retry-After`). |
| `SEND_SEED` | `true` | Sends `generationConfig.seed`. If the API rejects the field, the request is retried without it and the run is marked `seedSent: false`. |

Requests are strictly sequential, with one clip at a time.

## How Surprise me scores a mix

Each genre in `genres.json` has a typical BPM range, an **energy** and an **acoustic** value (0–1), and a **clash** value (0–1): how strongly it asserts its own identity in a blend. Each family lists its **near** families. The clash between two genres is:

```
distance = 0.30·family distance (same 0, near 0.5, otherwise 1)
         + 0.25·BPM-range gap (half/double time counts as close)
         + 0.20·|Δenergy| + 0.25·|Δacoustic|
clash    = clamp(1.2·distance + 0.5·mean(genre clash) − 0.22, 0, 1)
```

A mix's clash is the mean over its pairs. Surprise me picks a random primary, then adds partners weighted toward a mix clash of 0.4–0.7 (weight 1 inside that band, with a steep falloff outside it). About 60% of all genre pairs fall in that band. Around 95% of Surprise me mixes do.

## Files

```
gp-randomash/
├── index.html        page markup
├── styles.css        styles (light and dark; same palette as GP Mastering)
├── app.js            UI: picker, controls, prompt, generation, players, history
├── mix.js            genre index, clash scores, Surprise me, prompt template (browser + Node)
├── analyze.js        measured tempo, beat grid, downbeat, key, loudness; loop crossfade (browser, worker + Node)
├── lyria.js          Lyria/Gemini client: config, retries, refusal handling, response parsing
├── ace.js            ACE-Step pod client: config, address check, polling, errors (browser + Node)
├── flash.js          Flash pod client: config, address check, session polling, errors (browser + Node)
├── store.js          IndexedDB history and audio, output folder, history.json import/export
├── similar.js        Songs like this mix: Gemini seed songs, MusicAtlas client, merge and preview links (browser + Node)
├── split.html        bridge that runs gp-master's splitter, unmodified, from the sibling site
├── changelog.html    renders CHANGELOG.md in the browser
├── CHANGELOG.md      user-facing changes by date
├── CLAUDE.md         notes for Claude Code sessions
├── genres.json       138 genres in 14 families with BPM, clash, energy, acoustic, instruments
├── tools/dry-run.js  prints Surprise me prompts from the terminal, no API calls
├── tools/analyze-check.js  checks the measuring on synthetic audio (node)
├── .nojekyll         serve files as-is on GitHub Pages
└── README.md
```

## Privacy & credits

No server or account of its own. Prompts and settings go only to Google's Gemini API (`generativelanguage.googleapis.com`) under your own key, and only when **Dry run** is off and you press Generate. **Find similar songs** sends your genre names to ListenBrainz (`api.listenbrainz.org`, no key or account), then your genres, mood, tempo and key to Gemini under your key, then the seed songs' artist and title to MusicAtlas through the GP Song Tools relay on Cloudflare Workers (it stores nothing). **Preview** loads Spotify's or YouTube's player only when you click it; Spotify or Google then sees that visit. Song spec downloads are made in the browser and sent nowhere. With the Flash engine, the description, lyrics and settings go only to your own Flash address (a RunPod proxy or localhost) and the Flash key only as a Bearer header there. Clips, history, trims, your key (only if **Remember** is ticked) and your balance estimate stay in this browser; the optional output folder is on your own disk. The gp-master splitter runs on your device and downloads its models from `gp-songtools.github.io` the first time. Fonts load from Google Fonts. Pages load Cloudflare Web Analytics, shared by all GP Song Tools, for anonymous visit counts (no cookies; it never sees your prompts, clips or key).

Credits: music by Google's **Lyria 3** and **Lyria 4** models via the Gemini API (outputs carry Google's SynthID watermark); similar songs from [MusicAtlas](https://musicatlas.ai/) and genre tags from the [MusicBrainz](https://musicbrainz.org/) community via [ListenBrainz](https://listenbrainz.org/), with previews in Spotify's and YouTube's own players; stem splitting by [GP Mastering](https://gp-songtools.github.io/gp-master/help.html#credits) (MDX-Net models by Kimberley Jensen and KUIELab, distributed by Ultimate Vocal Remover; ONNX Runtime Web); the Instrument Sans font (SIL Open Font License); tempo, key and loudness measuring and the loop crossfade adapted from [music-mashup-studio](https://github.com/UceyL1n/music-mashup-studio) by UceyL1n (MIT License). Details: [Privacy & credits](https://gp-songtools.github.io/toolsmenu/privacy.html). What changed: [CHANGELOG.md](CHANGELOG.md), also shown at `changelog.html`.

## About the gp-master integration

gp-master runs its MDX-Net models only in the browser, through Web Workers and onnxruntime-web; it is not a Node library. Its `sep-pool.js` starts workers with `new Worker('./sep-worker.js')`, a path relative to the page. `split.html` therefore sets `<base href="../gp-master/">` and loads gp-master's own `sep-pool.js`, so gp-master's workers, runtime and models are used exactly as published. This only works when both sites share an origin, as they do on `gp-songtools.github.io`, or with the side-by-side local server above. To point at another copy, add `?gpm=/path/to/gp-master/` to the URL; it must be the same origin. Vocals are separated too (with gp-master's vocal model) when **Vocals** is ticked.

## Limits

- Lyria prompts are English only, and outputs carry Google's SynthID watermark.
- ACE-Step needs your own running pod, and the pod must allow this site (see above). Its tracks are instrumental only.
- Flash needs your own running pod with the proxy (see above). Its description limit is 4096 characters including lyrics; a song is rendered whole before it plays.
- Seeds make a recipe repeatable only as far as the model honors them.
- Separate stem generations are independent clips and may drift in timing or key.
