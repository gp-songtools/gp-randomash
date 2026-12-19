# Setting up ACE Music v1 Flash on your RunPod pod

Randomash's **Flash** engine uses [ACE Music v1 Flash](https://github.com/ACE-Music/ACE-Music-V1-Flash) running on your own RunPod pod.

Flash's own service only answers requests from the pod itself and has no key. A small proxy, `tools/flash-proxy.py` in this repo, sits in front of it:
- It checks a key you choose.
- It lets only Randomash's site (and `localhost`) call it from a browser.
- It passes on only what Randomash needs: start a song, follow it, download it, stop it.

Run everything below in a terminal on the pod (RunPod: your pod → **Connect** → web terminal or SSH).

## Before you start

- **GPU memory.** Flash needs roughly 9–20 GB depending on settings.
  - Next to ACE-Step on the same pod, a **48 GB** card (A6000, L40S, A100) has room for both.
  - On a **24 GB** card (RTX 4090, A5000), use one engine at a time: stop ACE-Step's API server while you use Flash, or give Flash its own pod.
- **Disk.** About 10 GB for Flash's models, plus room for songs. Put them on the `/workspace` volume, which survives pod restarts; the rest of the container doesn't.
  - Check what's free first: `df -h /workspace` and `du -sh /workspace/* | sort -h`. Plan on **about 12 GB free** for the models; the program (about 9 GB) and songs go on the container disk.
  - If it's short, grow the network volume in RunPod (**Storage → your volume → Edit**). Volumes can grow but never shrink, and you pay per GB per month.
- **Port.** ACE-Step's API already uses port 8001 on the pod, so the proxy uses **8002**.

## 1. Expose a port for the proxy

In RunPod: **Pods → your pod → Edit Pod → Expose HTTP Ports**, add **8002**, save.
- The pod restarts; `/workspace` is kept.
- The proxy's address becomes `https://<pod-id>-8002.proxy.runpod.net`.

## 2. Install Flash onto `/workspace`

```bash
curl -fsSL https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/latest/download/install.sh | sh -s -- --prefix /workspace/acemusic/bin
```

```bash
export PATH=/workspace/acemusic/bin:$PATH
```

The installer puts its Python environment (about 9 GB) **and downloads the models (about 10 GB) into `/root/.local/share/acemusic`**, on the container disk, which a pod reset wipes. Move the models onto the volume and leave a link behind:

```bash
mv /root/.local/share/acemusic/models /workspace/acemusic/models && ln -s /workspace/acemusic/models /root/.local/share/acemusic/models
```

After a pod reset, `acemusic setup` rebuilds the Python environment; the models on `/workspace` aren't downloaded again.

## 3. Start Flash

```bash
acemusic service start --models /workspace/acemusic/models --out /root/acemusic-songs
```

- **Keep `--out` on the container disk (`/root/acemusic-songs`), not on `/workspace`.** Flash saves every step of a song to its output folder, and on a RunPod network volume each save takes about 20 seconds: a 1-minute song took over 10 minutes. On the container disk the same song took 28 seconds. Songs there are lost when the pod resets, which doesn't matter, because Randomash downloads each mp3 when it's done.
- **The first start compiles the language model for your GPU**, which takes about 5–20 minutes; later starts take one to two minutes.
- **Next to a running ACE-Step**, the default start fails: Flash's language model asks for 60% of the card. Start ACE-Step first, then Flash with a smaller share:

  ```bash
  ACEMUSIC_LOW_VRAM=1 acemusic service start --gpu-memory-utilization 0.3 --models /workspace/acemusic/models --out /root/acemusic-songs
  ```

  On a 32 GB RTX PRO 4500 this fits: ACE-Step (xl-turbo) about 14 GB, Flash about 10.6 GB, 24.7 GB used in all.

Check that it answers on the pod:

```bash
curl -s http://127.0.0.1:23765/api/info
```

## 4. Start the proxy

Download the proxy and make a key. `token_urlsafe` makes keys from letters, digits, `-` and `_` only, so they never cause quoting trouble in a terminal.

```bash
curl -fsSL https://raw.githubusercontent.com/gp-songtools/gp-randomash/main/tools/flash-proxy.py -o /workspace/flash-proxy.py
```

```bash
python3 -c "import secrets; print(secrets.token_urlsafe(32))" > /workspace/.flash_proxy_key && chmod 600 /workspace/.flash_proxy_key
```

Start it in the background:

```bash
FLASH_PROXY_KEY="$(cat /workspace/.flash_proxy_key)" nohup python3 /workspace/flash-proxy.py > /workspace/flash-proxy.log 2>&1 &
```

On a RunPod network volume `chmod 600` may not stick (the file can still show `666`); the pod has a single user, so this matters only if others can open your pod.

Show the key, so you can paste it into Randomash in step 6:

```bash
cat /workspace/.flash_proxy_key
```

## 5. Check it from your own computer

```bash
curl -s https://<pod-id>-8002.proxy.runpod.net/healthz
```

That should print `{"ok": true, "flash": "ready"}`. `flash` says how Flash itself is doing: `ready`, `warming` (still loading), `failed` (its models didn't load) or `down` (not started yet, or stopped). Then check with the key, using single quotes around the header:

```bash
curl -s https://<pod-id>-8002.proxy.runpod.net/api/info -H 'Authorization: Bearer PASTE_KEY_HERE'
```

## 6. Connect Randomash

1. Open Randomash → **API keys & settings** → **Flash**.
2. Enter the address `https://<pod-id>-8002.proxy.runpod.net` and paste the key. Tick **Remember** if you want it kept in this browser.
3. Press **Check Flash**, then choose **Flash · your pod** under **Engine**.

## After a pod restart

Run steps 3 and 4 again; the key file is kept. Or let the pod do it. Save this as `/workspace/post_start.sh`, and give the pod the start command `bash -c "ln -sf /workspace/post_start.sh /post_start.sh; exec /start.sh"`:

```bash
#!/bin/bash
# The pod's START_SERVICES setting picks what starts: both (default), ace or flash.
S="${START_SERVICES:-both}"
case "$S" in both|ace|flash) ;; *) S=both ;; esac
export START_SERVICES="$S"
[ "$S" = flash ] || nohup bash /workspace/start_ace.sh > /workspace/ace_boot.log 2>&1 &
[ "$S" = ace ] || nohup bash /workspace/start_flash.sh > /workspace/flash_boot.log 2>&1 &
exit 0
```

`start_ace.sh` is your own script for starting ACE-Step. Save this as `/workspace/start_flash.sh`:

```bash
#!/bin/bash
B=/workspace/acemusic/bin/acemusic
# The proxy first, so its /healthz can say how far Flash is while it loads.
FLASH_PROXY_KEY="$(cat /workspace/.flash_proxy_key)" nohup python3 /workspace/flash-proxy.py > /workspace/flash-proxy.log 2>&1 &
[ -d /root/.local/share/acemusic/runtime ] || "$B" setup -q
mkdir -p /root/.local/share/acemusic /root/acemusic-songs
[ -e /root/.local/share/acemusic/models ] || ln -s /workspace/acemusic/models /root/.local/share/acemusic/models
if [ "${START_SERVICES:-both}" = both ]; then
  # Wait (up to 10 min) for ACE-Step, so Flash sizes itself to the GPU memory left.
  for i in $(seq 120); do curl -s -m 2 http://localhost:8000/health >/dev/null && break; sleep 5; done
  export ACEMUSIC_LOW_VRAM=1
  SHARE="--gpu-memory-utilization 0.3"
fi
"$B" service start $SHARE --models /workspace/acemusic/models --out /root/acemusic-songs
```

To choose what starts, set the pod's environment variable `START_SERVICES` to `both`, `ace` or `flash` in RunPod before starting it. On its own, Flash doesn't wait for ACE-Step and uses its normal share of the GPU.

## When something goes wrong

| You see | What it means |
| --- | --- |
| "The Flash proxy refused the key" (401) | The key in Randomash doesn't match `/workspace/.flash_proxy_key` |
| Check Flash says "warming up" or "models failed to load" | Flash is still compiling, or ran out of GPU memory; see `/root/.config/acemusic/service.log` and step 3 |
| "Flash isn't running on this pod" (502) | The proxy is up but Flash's service isn't; run step 3 |
| A web page instead of a reply, or "isn't answering" | The pod is stopped, or the proxy isn't running; run step 4 |
| "This website may not use this Flash proxy" (403) | The page isn't Randomash's site or `localhost`. To allow another site, start the proxy with `FLASH_ALLOWED_ORIGINS=https://that.site` |
| Nothing in Randomash, but the log shows requests | Look at `/workspace/flash-proxy.log` and Flash's own log (`acemusic ps`) |

## What the proxy allows

- **Requests passed on:** `GET /api/info`, `POST /api/sessions`, `GET /api/sessions/{id}`, `GET /api/sessions/{id}/events`, `GET /api/sessions/{id}/mp3|wav|flac` and `POST /api/sessions/{id}/stop`. Everything else is refused, including shutting Flash down, changing its settings and loading models.
- **Song fields passed on:** caption, lyrics, duration, max duration, seed, BPM, key, time signature, language, streaming and score. Anything else, such as making many songs at once, is dropped.
- **What Flash sees:** a local request, with no browser origin, no cookies and no key.
- **Settings:** `FLASH_PROXY_PORT` (default 8002), `FLASH_UPSTREAM` (default `http://127.0.0.1:23765`) and `FLASH_ALLOWED_ORIGINS` (default `https://gp-songtools.github.io`; `localhost` is always allowed).
