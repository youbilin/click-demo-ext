# ClickVideo Engine

Engine dependencies are isolated from the dependency-free core and Chrome extension.
Use Node 20.3 or later, Chromium/Chrome/Edge, and FFmpeg with FFprobe.

```powershell
npm ci --prefix packages/engine
node packages/engine/cli.mjs presets
node packages/engine/cli.mjs tts C:\path\to\project
node packages/engine/cli.mjs mix-audio C:\path\to\project
node packages/engine/cli.mjs mux-audio silent.mp4 mix.wav final.mp4
```

The default provider is the built-in Edge read-aloud WebSocket client. Python is
optional. OpenAI-compatible speech endpoints accept a `baseUrl` ending in `/v1`,
model, voice, speed, instructions, and extra non-credential headers/body fields.
Provider responses must contain a supported audio stream. FFprobe measures the
actual duration before timeline alignment. Native word boundaries are preferred;
otherwise subtitles are explicitly labelled `vad-estimated` or `duration-estimated`.

Configuration lives in `~/.clickvideo/app-config.json`, outside all projects.
Credentials are stored using Windows DPAPI and referenced by `secretRef`. To set
one through the CLI, pass its value on stdin to `set-secret`; never put it in an
argument or a project file. Other platforms can inject an OS vault adapter.

`configure patch.json [configDir]` updates settings with atomic writes and revision
checks. `presets` returns only public settings and credential availability.
Custom TTS executables receive JSON on stdin and return JSON containing `audioPath`,
optional `extension`, and optional millisecond `words`; no shell is involved.

The audio mixer uses two-pass FFmpeg loudness normalization targeting -14 LUFS,
stereo 48 kHz PCM, smooth BGM ducking, and deterministic click/typing/transition
effects. The final MP4 rename is atomic, so cancellation preserves prior exports.

Run the repository tests with `node scripts/test.mjs`. Media tests require FFmpeg;
the Windows vault test runs on Windows. External provider latency/availability
depends on the network; cached synthesis makes subsequent edits incremental.
