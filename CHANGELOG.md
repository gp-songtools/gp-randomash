# Changelog

All notable changes to Randomash, newest first. The app has no version numbers, so entries are grouped by date.

## 2026-12-26

### Added

- **Measured tempo and key.** (The tempo is looked for near the tempo you asked for first, so a 140 BPM song isn't reported as 70.) Every clip, stem and trim now shows what it really is, measured in your browser: its tempo, where the first downbeat lands, and its key (stems with drums only skip the key). Each is compared with what you asked for, and a tempo or key that differs is shown in red, so you can spot a stem that drifted from the others. Half or double time and the relative major or minor are named as such. Free; nothing is sent anywhere.

### Changed

- **Loudness report.** The measured line also shows each clip's loudness (LUFS), its true peak (dBTP) and any clipped samples, in red when it may distort.
- **Match loudness.** Tick **Match loudness (−14 LUFS)** in Trim to save a cut at −14 LUFS, never above a −1 dBTP true peak, so layered cuts sit at the same level.
- **Seamless loops.** Trim's cuts now loop without a click: the last 24 ms crossfade into the audio just before the start, so the join sits before the downbeat and the downbeat stays clean. Loop region plays exactly what Save trimmed WAV writes. Untick **Seamless loop** for a plain cut with short fades, as before.
- **Trim snaps to the real beat.** Bars and beats now follow the clip's measured beat grid (its measured tempo and first downbeat) instead of assuming the song starts on a downbeat at exactly the tempo you asked for. Opening Trim selects four bars from the first downbeat. With no steady beat found, it works as before.

## 2026-12-20

### Added

- **Edit a Lyria 4 song.** Every Lyria 4 song now has an **Edit** button, in History and under the result. Describe a change in your own words (or start from Replace a part, Extend the end, Add an intro, Change lyrics or Restyle) and Lyria 4 makes a new version that keeps everything you didn't ask to change. Section names from the song's plan (Intro, Verse 2, Chorus…) appear as chips you can click into the text. An edit costs $0.10, shown before you send; with Dry run on, the request is only shown.
- **Versions in History.** Edited versions are grouped under the original (v1, v2, v3…), each with its own play, download, restore, edit and delete. You can edit any version, which starts a new branch. Deleting the original keeps its versions together.
- **Stems from this version.** In the edit panel, isolate the drums, bass, chords and pads, melody (and vocals) from any version, $0.10 per part, added to that version's clips.
- Google keeps a Lyria 4 song for 55 days. After that, Edit is greyed out with a note saying why.

### Fixed

- **Lyria 4 songs** failed straight away with "Network error while starting the Lyria 4 song: Failed to fetch". The browser blocked the request before it was sent, so nothing was made or charged. Lyria 4 now works from the page.

## 2026-12-19 — Flash engine, Lyria 4

### Added

- **Lyria 4 song** as a third Length choice, next to Clip and Full song: Google's newest music model, up to 5 minutes, $0.10 a song. It has no seed, so runs can't be repeated exactly.
- **Stems that line up, with Lyria 4.** With Lyria 4 song and Stems ticked, Lyria 4 makes the full mix first, then isolates the drums, bass, chords and pads, melody (and vocals, when ticked) from that same mix. The parts come from one recording, so they line up with the mix and with each other. It costs $0.10 for the mix plus $0.10 per part, shown before you generate. If the mix is refused, the parts are skipped and nothing more is charged.
- Bands to mash now says Suno refuses some band names (Deftones, Metallica and Daft Punk in a test), so one or two bands work best.
- **Bands to mash (Suno only)**: type up to four bands, separated by commas, and the Suno loop song spec's description starts with "a mash-up of the styles of …" (or "in the style of …" for one). Suno now accepts band names and leans into their sound. They never go to Lyria, ACE-Step or Flash.
- **ACE Music v1 Flash as a third engine.** Choose **Flash · your pod** next to Lyria 3 and ACE-Step and Randomash generates on your own RunPod pod, with no per-clip charge. Enter the Flash address and key under **API keys & settings**, then press **Check Flash**. Setup steps are in `docs/flash-pod-setup.md`.
- **Flash sings.** Tick **Vocals** and write lyrics in the new box (section tags like `[Verse 1]` and `[Chorus]` shape each part, about 30 languages). With no lyrics the song is an instrumental, and a note says so. A live character count shows the 4096-character limit for description plus lyrics, and Generate is blocked when you go over.
- **Duration slider** for Flash, from 10 seconds to 10 minutes. Stems (with a vocals-only part when you wrote lyrics), the gp-master splitter, Trim and Heard before work with Flash songs. Cancel asks Flash to stop the song.
- History shows Flash runs with their duration (and "vocals" when sung), and restoring one brings back the engine, duration, vocals and lyrics. Your Lyria prepay balance is never touched by Flash runs.

### Changed

- **Check Flash** now shows what Flash reports about itself: ready, warming up (the first start can take up to 20 minutes) or models failed to load, plus its precision and backends, and "busy" while a song is being made.
- The Flash pod guide now covers running Flash next to ACE-Step on one GPU, keeping its models on `/workspace`, and a start script for pod restarts. It also keeps Flash's song files off the network volume: saving there made a 1-minute song take over 10 minutes instead of about 30 seconds.
- The Flash proxy's `/healthz` page now also says whether Flash is ready, still loading or failed, and the pod guide's start scripts can start ACE-Step, Flash or both.
- ACE-Step stays as it was, beside Flash. The Vocals tick now also shows for Flash (and still hides for ACE-Step).

## 2026-12-16 — Heard before

### Added

- **Hear a mix you've already made.** When the genres in your mix match a run you've made before (same genres, in any order), one of its saved clips starts playing in a **Heard before** row under Current mix. With several matching runs it picks one at random, and **Another** plays a different one. It stops when you change the mix or press Generate, and never starts by itself on page load or when you restore a run from History. Turn it off with **Auto-play matches** in History.

## 2026-12-13 — ACE-Step engine

### Added

- **ACE-Step as a second engine.** Choose **ACE-Step · your pod** next to Lyria 3 and Randomash generates on your own RunPod pod, with no per-clip charge. Enter the pod address and key under **API keys & settings**, use **Check pod** to see the loaded models, and pick a model and step count if you want to.
- **Duration slider** for ACE-Step, from 10 seconds to 10 minutes.
- ACE-Step uses style tags instead of a sentence, always makes instrumentals, and still supports stems and the gp-master splitter. Your Lyria prepay balance is never touched by ACE-Step runs.
- A copy-ready command in settings that lets the GitHub Pages site talk to your pod (it always works on localhost).
- History shows ACE-Step runs with their duration, and restoring one brings the engine and duration back.
- **LoRA switch for ACE-Step** (Alt rock). Turn the style add-on on your pod on or off, with a strength slider. Before each song Randomash sets the pod to match the switch, and it doesn't send the song if that fails. While it's on, the LoRA's trigger word goes at the start of the prompt that is sent (your text stays as you typed it). The switch starts from the pod's real setting, and is greyed out when the pod has no LoRA loaded or can't be reached.

### Changed

- When **Generate** is greyed out because there's nothing to send, a short note under it now says why: pick at least one genre, or the prompt is empty.
- The header button is now **API keys & settings**, with a small dot when the selected engine still needs a key.
- Help text for the prompt, stems, splitter, Generate and Dry run now covers both engines.

### Fixed

- **ACE-Step steps are right after a reload.** With Steps left blank and Pod default, Randomash now asks your pod which model it runs when the page opens, so an xl-turbo pod gets 8 steps without pressing Check pod (it used to send 50 until you did). The Steps box shows the number it will send.
- **LoRA status errors are clearer.** When your pod answers with an error, the LoRA switch now shows the pod's own reason and what to do, instead of saying the server isn't reachable.
- **Songs work again before the pod has loaded its model.** ACE-Step loads its model on the first song, and until then every LoRA request fails, so Randomash refused to send anything. Now, with the LoRA switch off, the song is sent without LoRA requests (which loads the model), and the switch is checked again after every run.
- **Check pod now lists your pod's models.** It said the pod did not list them because ACE-Step answers its usual model address in a different format. The Model menu now shows the pod's loaded models first, then the ones Spec to AI Music offers (marked "not loaded on the pod" when the pod hasn't loaded them).


## 2026-12-01 — Songs like this mix

### Added

- **Find similar songs**: Gemini names real songs that already blend your genres, and MusicAtlas finds released songs near them, with songs found from more than one of those seeds listed first. **Preview** plays Spotify's 30-second clip (the whole song if you're signed in to Spotify), or YouTube's player when there's no Spotify link, and each song links out to Spotify or YouTube. It uses one small Gemini text request with your key, not Lyria.
- **Find similar songs** also lists songs tagged with all your genres on ListenBrainz (MusicBrainz community tags). It needs no key, so you get this list even without a Gemini key. Songs both sources find are marked *both* and listed first.
- **Blueprint** on each similar song opens GP Blueprint with that song filled in, to build a Suno and Mozart AI kit from a real recording of your blend.

## 2026-11-20 — Mixing workspace

### Added

- Load a deep house and neo-soul example to see how the genres combine in a Lyria prompt.

### Changed

- The genre library, sound controls, prompt and history use a responsive mixing workspace with larger labels and numbers. The changelog shares the same design.
- Dry run says when no request will be sent. Settings and history show feedback beside their controls, and the waveform supports keyboard seeking.

### Fixed

- When Lyria withholds audio for possible similarity to an existing work, show a concise explanation and how to revise the prompt.

- The browser tab uses dice in the app’s teal.

## 2026-11-18

### Added

- **Download song spec (loop)** under Generate: saves a GP Song Tools song spec for a Suno loop from the current mix and prompt, always instrumental, with the tempo and key filled in. Open it in Spec to Suno or give it to Claude. Free; nothing is sent anywhere.

## 2026-11-13 — Full songs, vocals, keys and modes; joins the GP Song Tools

### Added

- **Full-song length**: choose a 30-second clip or a full song.
- **Trim**: drag across a clip's waveform to select a section, snap it to beats or bars, preview it as a seamless loop and save it as a WAV with the run. Trimming happens entirely in your browser.
- **Vocals** checkbox: the prompt asks for vocals instead of "instrumental", in the style of the primary genre (growled, rapped, toasting, scat and many more). Stems add a vocals-only part, and the GP Mastering split also separates vocals. Lyrics the model returns are shown under the result.
- **Key**: let Lyria choose, or pick one of the 12 keys, spelled to suit major or minor.
- **Modes**: with Modal key feel, pick any of the seven modes, each with a one-word mood (Dorian · soulful, and so on).
- **ⓘ buttons** beside every field explain what it does, on hover, keyboard focus or tap.
- **Genre chips** show what they add to the prompt on hover: their wording, default tempo and instruments, as primary and as secondary.
- New genres: progressive rock, industrial, nu-metal, thrash metal, illbient, horrorcore, metalcore, death metal, swamp blues, doo-wop and EDM. There are now 138 genres in 14 families.
- **Prepay balance box**: type in the balance AI Studio shows, and Randomash subtracts its estimated cost for each clip Lyria returns. The balance stays visible in the Current mix bar, turning amber when it's low and red at zero, and Generate asks first if a run would go below zero.
- **Changelog** page, and **Changelog**, **Privacy & credits** and **More GP Song Tools** links at the bottom of the page.

### Changed

- Rock and metal are now two families, Rock and Metal. Their chips use shorter labels such as "thrash", while prompts, the mix bar and history keep the full names. Search matches either.
- When your Gemini prepay balance is really empty, Randomash says so instead of retrying the call.
- The seed's explanation is clearer.
- The browser tab now shows Randomash's own icon, 🎲, the same one as on the GP Song Tools menu.
- Randomash now counts visits with Cloudflare Web Analytics: anonymous totals only, with no cookies. It never sees your prompts, clips or key. The Privacy & credits page explains what it reports.

## 2026-11-13 — First release

### Added

- **Genre blender for Lyria 3**: pick from a large list of genres, watch the prompt update live, and generate instrumental clips with your own Gemini API key.
- **🎲 Surprise me** picks two or three genres, weighted towards an interesting clash. A **clash** badge rates the mix as smooth, interesting or chaotic, and warns when too many genres would make it muddy.
- **Shape** controls: tempo, energy, 16 moods, key feel, arrangement and a seed you can lock to regenerate the same recipe.
- The composed **Lyria prompt** is editable, with a reset back to the live version.
- **Stems**: generate drums, bass, chords and melody as separate clips, or generate one mix and split it in your browser with [GP Mastering](https://gp-songtools.github.io/gp-master/)'s stem splitter.
- **Dry run**, on by default, shows the exact request and its estimated cost without calling anything.
- **History** of every run in this browser, with stars, ratings and notes. Click a run to restore its settings, and export or import it as `history.json`. In Chrome or Edge, runs can also be saved to a folder you choose.
- If the safety filter refuses a prompt, the reason appears under Generate and the rest of the page keeps working.
