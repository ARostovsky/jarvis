# Voice input

Voice input is an optional push-to-talk feature. A mic button next to SEND records the microphone on the machine that runs Jarvis. A local Whisper model (faster-whisper, in a Python sidecar) turns the audio into text, and the text goes to the selected agent like a typed message. Audio stays on your machine.

This page is the reference for voice: use, setup, configuration and internals. [USAGE.md](USAGE.md) only points here.

Contents:

- [See it in action](#see-it-in-action)
- [How it works](#how-it-works)
- [Setup](#setup)
- [Using it](#using-it)
- [Mute while recording](#mute-while-recording)
- [Vocabulary](#vocabulary)
- [Configuration](#configuration)
- [Server endpoints](#server-endpoints)
- [Files](#files)
- [Privacy](#privacy)
- [Known limits](#known-limits)

## See it in action

Hold, talk, let go. Jarvis does the rest.

![Hold the mic, speak, release: the sentence is sent and Jarvis starts two agents](screenshots/voice/hold-to-talk.gif)

1. **One button.** A MIC button sits next to SEND. Hold it (or `Ctrl+Space`, or `Alt+V`) and speak.

![The MIC button next to SEND](screenshots/voice/01-mic-button.png)

2. **Live meter.** The button turns red and a strip shows the time: `release sends`.

![Recording: red MIC button and a timer strip](screenshots/voice/02-recording.png)

3. **Local transcription.** Let go: Whisper runs on your own machine and turns the audio into text.

![Transcribing, Esc discards](screenshots/voice/03-transcribing.png)

4. **Spoken goal in, team out.** The text goes to Jarvis like a typed message. Jarvis splits the job and starts agents.

![Two agents working after a spoken request](screenshots/voice/04-agents-working.png)

5. **Report back.** When the agents are done, Jarvis tells you what they did.

![Jarvis reports that both agents finished](screenshots/voice/05-report.png)

6. **Changed your mind?** Drag the pointer away from the button and let go: nothing is sent.

![Dragging away cancels the recording](screenshots/voice/06-cancel-by-dragging.png)

*The pictures are real screenshots of Jarvis. They are recorded headless on an isolated instance with a stubbed microphone, a stubbed Whisper (the spoken sentence is fixed) and scripted agents, so no audio device, model or API is used.*

## How it works

1. The UI posts `/api/voice/start`. The server spawns `pw-record --raw --rate 16000 --channels 1 --format s16 -` (the default source, no `--target`) and keeps the samples in memory. The browser never touches the microphone, so it asks for no permission.
2. While the button is held, the UI polls `/api/voice/level` every 100 ms for the meter. Each poll also renews a lease.
3. On release the UI posts `/api/voice/stop`. The server ends the capture and writes the audio to the sidecar as one frame. The sidecar cuts the silence (Silero VAD), runs Whisper and filters likely hallucinations. The server returns `{text}`.
4. The UI sends the text to the agent that was selected at press time (`POST /api/send`), or inserts it into the input box (autosend off in voice.json).

Voice is off unless `JARVIS_VOICE` is `1`; `0` or unset means off. Any other value is reported in the log, ignored, and the next source decides: shell, then the Jarvis env file, then off. When voice is off, `src/voice/voice.ts` is not even loaded, there are no `/api/voice` routes and no process. Every other voice setting lives in `voice.json` (see [Configuration](#configuration)).

The server calls `listen` first and runs the preflight afterwards, so a slow preflight never delays the start. The mic button appears a moment later; reload the page if it is missing right after a start.

`jarvis start` and `jarvis restart` print one status line when they start the server, for example `voice input: enabled (env file)` or `voice input: disabled (default)`. A value that is not `1` or `0` is reported there too and ignored. A server that is already running is not touched and prints no such line.

The sidecar (`voice/server.py`):

- Starts on the first recording and handles one job at a time.
- Exits after `idleS` without work, which frees the VRAM.
- A crash or a job over `timeoutS` fails that one recording; the next job starts a fresh sidecar.
- On stdin: frames of a 4-byte big-endian length, then that many bytes of 16 kHz mono s16le PCM.
- On stdout: one JSON line per frame (`{"text"}`, `""` meaning no speech, or `{"error"}`).
- stderr is for logs, never audio or text. EOF on stdin ends the sidecar.
- A frame over 4 MiB (about 131 s) is answered with an error and the sidecar exits.

## Setup

1. Linux with PipeWire and `pw-record` (package `pipewire`, or `pipewire-bin` / `pipewire-utils`). Jarvis records the default input of the sound server: the one `wpctl status` marks with `*` under Sources. The default model needs a GPU: it peaks near 4.1 GB of VRAM, and the sidecar waits for 4500 MiB free before loading it. Without a GPU use `cpu`.

2. Run `voice/setup.sh`. What it does:

   - Creates the venv: `voice/.venv` in a checkout. In an installed copy (`install.sh`) it is `<prefix>/voice-venv`, outside the version folder so upgrades keep it. `JARVIS_VOICE_VENV` overrides the location.
   - Installs `faster-whisper`, `numpy` and the CUDA 12 libraries.
   - Downloads `large-v3` (or `$JARVIS_VOICE_MODEL`) and `large-v3-turbo`. This is the only network step; the sidecar never downloads.
   - `npm ci` does not touch `voice/`.
   - The installer offers this step (`--voice`/`--no-voice`, `JARVIS_INSTALL_VOICE`), and `jarvis voice-setup` runs it any time.
   - To use another Python, set `python` in voice.json to one that has `faster-whisper`.

3. Turn voice on: set `JARVIS_VOICE=1` in the environment, or put `JARVIS_VOICE=1` on a line in the Jarvis env file (`~/.config/jarvis/env`): Jarvis reads that optional file of `KEY=value` lines at start. A variable in the shell wins over the file, so `JARVIS_VOICE=0` switches voice off even when the file says `1`. If there is no GPU, also set `mode` to `"cpu"` in `$XDG_DATA_HOME/jarvis/voice.json` (`~/.local/share/jarvis/voice.json`); Jarvis creates the file with defaults on first start, restart Jarvis after editing it. Every setting is in [Configuration](#configuration).

Preflight: `pw-record` must be in `PATH`, and `<python> -I -c "import faster_whisper"` must work (checked once). If a check fails, Jarvis starts as usual, logs one `voice disabled: ...` line to `server.log` (for example `voice disabled: pw-record not found`) and shows no mic button.

Models: `large-v3` on CUDA (float16, beam 5), loaded on the first recording and unloaded after the idle time. Before loading, the sidecar waits up to 20 s for 4500 MiB of free memory on GPU 0 (when `nvidia-smi` exists) and then fails with who holds it. On the CPU, `large-v3-turbo` (int8, beam 1) is used. After a lost CUDA context or an unusable GPU, the sidecar switches to that CPU model until it restarts. The `model` setting of voice.json picks another model.

## Using it

Hold the mic button, or hold `Ctrl+Space` in the input box, or `Alt+V` anywhere (not while a dialog is open), and release to transcribe and send. Recording starts when the first audio arrives from `pw-record`: wait for the red button before the first word. The button turns red with a level meter, and a strip replaces SEND (`● 0:07 release sends`). In a narrow panel the hint is cut with an ellipsis, the timer never; the typed draft keeps at least 28% of the row.

**Cancel** (nothing is sent or transcribed):

- Release within 0.4 s of the press (a tap); the message says `Hold to talk`.
- Press `Esc`.
- Drag the pointer more than 60 px away from the button and release there. The button turns grey and struck through, the strip says `release cancels`; drag back to keep recording.
- With autosend, switching to another window also cancels.

**Transcribing:** the strip says `transcribing… Esc discards` and the button ignores presses. `Esc` then drops the text when it arrives; the transcription itself still runs to the end.

**Autosend (default).** The text goes to the agent selected at press time, not the one selected at release. Text already in the input box goes with it, as one message: the draft, a blank line, the transcript.

- After a successful send the box is cleared like after SEND, except for text typed after the release: it stays, and the draft part that was sent is cut from it.
- If the recording is cancelled, the transcription fails or the send fails, the draft stays in the box.
- A failed send puts the transcript into that agent's draft.

**Autosend off.** The `autosend: false` setting inserts the text into the input box at the caret and never sends it by itself. Losing the window then counts as a release, not a cancel.

**Guard.** Voice follows the typing guard: for an agent that works for a lead the input is read-only, so recording does not start until you double-click the input to unlock it. The mic button is greyed out like SEND while the input is read-only. If the agent is guarded when the text arrives, it goes into the draft instead.

**Messages.** `No speech recognized` (empty text; a muted microphone records silence, check `wpctl status`), `Microphone unavailable: <reason>` (start failed, for example `pw-record not found`), `voice failed: <reason>` (transcription failed), `Recording stopped` (the server ended the recording: lease expired, restart, another tab).

**Limits on a recording.** It stops by itself after `maxS` (60 s; the audio so far is still transcribed). The recorder never outlives its use: it also dies on release, `Esc`, when the page stops polling `/api/voice/level` for `leaseS` (4 s: tab closed, crash) and when Jarvis exits. Only the tab that started a recording can stop or cancel it. There is one recording at a time.

## Mute while recording

By default Jarvis mutes the default output (sink) while it records, so speakers do not bleed into the microphone. It needs `wpctl`; without it Jarvis logs `voice: wpctl not found, the output is not muted while recording` and records anyway. `muteOutput: false` turns the mute off (a mute left by an earlier run is still undone at start).

- The sink is resolved once, at the first mute, to its numeric id and `node.name` (`wpctl inspect @DEFAULT_AUDIO_SINK@`). Every later call targets that id, so a default sink that changes mid-recording (headset reconnect) is not unmuted by mistake. If inspect fails, nothing is muted (one log line).
- A sink the user had already muted is left alone and never unmuted.
- State is the marker file `voice-muted` in the data dir: JSON `{sink, name, holders: [{id, pid, start}]}`, shared by every Jarvis process.
- The marker is changed under the lock directory `voice-muted.lock`, by writing to a temp file and renaming. The lock's `owner` file holds a token that only the owner may release; a dead owner, or a lock older than 30 s, is renamed away and taken at once.
- Each recorder is one holder: the first holder mutes, the last one unmutes. A holder with a dead pid, another process start time (recycled pid) or none (the old pid-only marker) is dropped.
- Unmute happens on child close, a failed start, `exit` and SIGTERM/SIGINT/SIGHUP. At start `recover()` (and each `engage()`) undoes a mute that no live holder owns, following the node name when the id is gone or taken by another node. It drops the marker only when wpctl says the node is not found; a timeout keeps it.
- A failed unmute keeps the marker. It is retried every 2 s, up to 5 times, and by the next start or exit hook; then `voice: cannot unmute sink <id>` is logged.
- The lock is waited for without blocking the event loop (25 ms timer, up to 15 s, then it runs unlocked) except in `recover()` and the exit hooks. The `wpctl` calls are synchronous (1.5 s each, at most six under the lock), so a hanging `wpctl` can stall the server for seconds.
- By design: a mute that the user sets during a recording is undone at its end; if the marker file is deleted while two Jarvis record, the first to finish unmutes.

## Vocabulary

Whisper gets a prompt that biases it toward English names and developer terms, which it would otherwise transliterate from non-English speech. The prompt is a plain list of terms, never a sentence: Whisper can echo the prompt, and an echoed sentence would be sent to an agent. Order, first to last:

1. The built-in list (`DEFAULT_PROMPT` in `voice/stt.py`). Its neighbours are ordered so no two form a phrase said alone ("git commit", "npm test"); a test guards that. `promptDefault: false` leaves it out.
2. The words of the vocabulary file `$XDG_CONFIG_HOME/jarvis/voice-vocab.txt` (the `vocabFile` setting overrides the path): one word or phrase per line, `#` lines and blank lines ignored. [`voice/voice-vocab.example.txt`](../voice/voice-vocab.example.txt) is a starting point. The sidecar checks the file's mtime before each transcription and rebuilds the prompt when it changed, so edits apply to the next recording without a restart.
3. The `prompt` setting, extra terms joined with `, `.

Whisper keeps only the last 223 prompt tokens (`PROMPT_TOKENS`, estimated by `est_tokens`), so the vocabulary file words are cut from their end to fit.

**By chat.** With voice on, the arbiter has the tool `voice_vocab` (`add`, `remove`, `list`). Tell Jarvis "add the word X to the voice dictionary". It writes the word as you spelled it. `src/voice/voice-vocab.ts` skips a word that is empty, starts with `#`, contains a newline, is over 80 characters, is already there (case-insensitive) or would push the file over 8 KiB; `remove` matches case-insensitively; writes go through a temp file and rename. When the words probably exceed the prompt it returns a warning (a fixed estimate of about 150 tokens, not the exact budget). The tool and a line of the arbiter prompt exist only when `JARVIS_VOICE` is on.

**Echo filter.** `echoes_prompt` in `voice/stt.py` drops a result that equals or nearly equals the prompt, starts like it, or repeats a run of 2 or more of its terms (a prompt under 4 words only when repeated whole). Other filters: segments with a high `no_speech` probability, a low log-probability or a high compression ratio; known subtitle-credit hallucinations ("thanks for watching"); and short phrases that are also real speech ("thank you", "thanks a lot") when they are the whole clip and Whisper doubts them or the voiced part is short. Speech shorter than 0.25 s counts as no speech.

**Languages.** The `langs` setting (default `en,ru`) lists the allowed languages. If Whisper detects another one, the clip is decoded again with the best allowed language. An invalid code stops the sidecar at start.

## Configuration

Voice has one environment variable: `JARVIS_VOICE`, the on/off switch ([How it works](#how-it-works)), the same pattern as `JARVIS_TELEGRAM`. Every other setting lives in `$XDG_DATA_HOME/jarvis/voice.json` (`~/.local/share/jarvis/voice.json`), the same pattern as `runners.json`. The file is created with defaults on first start and read once when the server starts; restart Jarvis after editing it. `version` is must-have: a missing or invalid one stops the server with a message; any other invalid setting prints a warning and its default is used. The field reference, with the allowed values of every setting, is `src/voice/voice.schema.json`.

All settings are optional except `version`.

| Setting | Default | What it does |
|----------|---------|--------------|
| `version` | 1 | File format version. Jarvis reads version 1 |
| `mode` | `gpu` | `cpu` forces the CPU model |
| `python` | `<app>/voice/.venv/bin/python`, else `<prefix>/voice-venv/bin/python` of an installed copy, else `python3` | Interpreter for the preflight and the sidecar |
| `model` | `large-v3` (`large-v3-turbo` on the CPU) | Sidecar model |
| `langs` | `en,ru` | Languages the sidecar picks from |
| `prompt` | unset | Extra terms appended to the prompt |
| `promptDefault` | `true` | `false` leaves the built-in term list out (an empty prompt when `prompt` is empty too) |
| `vocabFile` | `$XDG_CONFIG_HOME/jarvis/voice-vocab.txt` | Vocabulary file |
| `autosend` | `true` | `false` inserts the transcript into the input box instead of sending it. Reported to the UI as `voiceAutosend` |
| `idleS` | `600` | Idle seconds before the sidecar exits |
| `timeoutS` | `120` | Seconds one job may take; then it fails, the sidecar is killed and the next job respawns it |
| `maxS` | `60` | Recording cap in seconds; capture stops, the samples stay for `/api/voice/stop`. Reported to the UI as `voiceMaxS`. Keep it under about 130 s (see [Known limits](#known-limits)) |
| `leaseS` | `4` | A recording whose `/api/voice/level` is not polled for this long is killed and discarded |
| `muteOutput` | `true` | `false` does not mute the output while recording |
| `debugWavDir` | unset (off) | Directory. **Deliberately writes your audio and its transcript to disk** (see [Privacy](#privacy)) |

Tests only (never needed in real use):

| Setting | What it does |
|---------|--------------|
| `command` | Whole spawn command of the sidecar as an array; skips the Python preflight (`["node", "e2e/fake-voice.ts"]`) |
| `captureCommand` | Whole capture command; it must write raw 16 kHz mono s16le to stdout. Its executable is the one the preflight looks for |
| `muteCommand` | Command standing in for `wpctl` (`["node", "e2e/fake-mute.ts", statefile]`; `e2e/fake-wpctl.ts <dir>` behaves like the real one, with several sinks, a movable default, gone nodes and hanging calls) |

Tests and e2e run voice with `JARVIS_VOICE=1` and the stub commands in the test server's voice.json, never real Python, models or PipeWire.

## Server endpoints

Every `/api/voice` POST has the same Host, Origin and content-type checks as other POSTs (403 otherwise), `/api/voice/level` included, because it renews the lease. The routes exist only when voice is on and its preflight passed (404 otherwise). An error carries its own status; anything without one is a 400 with the message as the body.

| Endpoint | Body | Answer |
|----------|------|--------|
| `GET /api/workspaces` | | adds `voice` (true only when voice is on and the preflight passed), `voiceAutosend` and `voiceMaxS` (the recording cap; the UI's auto-stop timer uses it) |
| `POST /api/voice/start` | `{}` | `{id}` once `pw-record` delivers audio; 409 `already recording`; 500 with the reason when `pw-record` is missing, exits (with its last stderr line) or sends no audio for 3 s |
| `POST /api/voice/stop` | `{id}` | `{text}` after transcribing (empty = no speech or no audio); 409 when nothing records or the id is another recording's; 400 with the sidecar's error text |
| `POST /api/voice/cancel` | `{id}` | 204; kills the recorder and discards the audio; 409 for another recording's id, a no-op when nothing records |
| `POST /api/voice/level` | `{id}` | `{recording, level}`, `level` 0 to 1 (RMS of the last 100 ms, times 4, capped at 1); `recording: false` for an unknown id, so a stale tab learns it lost its recording |

`start` returns an id that `stop`, `cancel` and `level` must pass, so a stale tab cannot touch another tab's recording. The UI chains one `level` request after each answer (100 ms apart) while held, and goes idle with the message `Recording stopped` when `recording` is false or after three failed requests.

## Files

| Path | What it is |
|------|------------|
| `src/voice/voice.ts` | Backend, imported by `server.ts` only when `JARVIS_VOICE` is on: `createRecorder` (capture, one recording, ids, cap, lease), `createMuter` (output mute), `createSidecar` (lazy spawn, one job at a time, idle kill, per-job timeout), `withDebugDump`, `initVoice` (preflight and wiring). The capture child also dies when Jarvis exits (`exit` hook, plus `setpriv --pdeathsig TERM` when `/usr/bin/setpriv` exists, which covers SIGKILL) |
| `src/voice/voice-vocab.ts` | The vocabulary file and its `voice_vocab` rules (pure Node) |
| `src/voice/voice-config.ts` | The voice config file (`voice.json`): schema validation, defaults, the typed config. Mirrors `src/pipeline/pipelines-config.ts` |
| `src/server/server.ts` | Loads `voice.ts`, adds the `/api/voice` routes and the `voice*` fields of `GET /api/workspaces` |
| `src/agents/agents.ts` | The `voice_vocab` MCP tool and the arbiter prompt line, both only with voice on |
| `public/js/voice.js` | The voice block: `#mic`, `#recbar`, push-to-talk, cancel rules (`MIC_TAP_MS` 400 ms, `MIC_AWAY_PX` 60, tracked with pointer capture and `pointermove`, never `pointerleave`), meter, autosend and draft handling |
| `voice/server.py` | The sidecar loop and protocol |
| `voice/stt.py` | Model loading (GPU wait, CPU fallback), VAD trim, prompt and vocabulary, language choice, hallucination filters |
| `voice/setup.sh`, `voice/pyproject.toml` | Environment and model download; the dependency list for reference |
| `voice/test_voice.py` | Python tests of the sidecar (`pytest`) |
| `voice/voice-vocab.example.txt` | Example vocabulary file |
| `test/voice/voice.test.ts`, `test/voice/voice-mute.test.ts`, `test/voice/voice-vocab.test.ts` | Unit tests of the recorder, sidecar, mute and vocabulary |
| `e2e/voice/voice.spec.ts` | UI test against a server of its own (port `MAIN_PORT + 1000`) |
| `e2e/fake-voice.ts`, `e2e/fake-capture.ts`, `e2e/fake-mute.ts`, `e2e/fake-wpctl.ts` | Stand-ins for the sidecar (reply depends on the frame size), `pw-record` (modes `tone`, `odd`, `silent`, `exit`) and `wpctl` |

## Privacy

Audio lives in memory only. It is never written to disk and never logged to `server.log`, and neither is the transcript. The one exception is the opt-in `debugWavDir` setting: `withDebugDump` writes each clip to `<dir>/last.wav` (16 kHz mono s16) and the text to `<dir>/last.txt`, overwriting. The directory is `0700`, the files `0600`, and each is written through a temp file and renamed so that a symlink at `last.wav` is replaced, not followed. The "never stored" rule holds only while the setting is empty. A write failure never fails the transcription.

With autosend (default) the transcript is posted to `/api/send` like typed text, so it lands in the event log as a user message. With autosend off it only goes into the input box.

## Known limits

- Linux with PipeWire only (`pw-record`, optionally `wpctl`). No macOS capture.
- The default model needs a GPU: it peaks near 4.1 GB of VRAM, and the sidecar waits for 4500 MiB free before loading it. The CPU fallback is slow.
- Languages are selectable through `langs`; each pick needs a model that supports it.
- One recording at a time per server, and one transcription at a time; a second tab's start gets 409.
- The sidecar refuses a frame over 4 MiB (about 131 s of audio). `maxS` above that makes long recordings fail and restart the sidecar.
- Escaping while transcribing drops the text but does not abort the sidecar job.
- A mic muted in the sound server records silence and gives `No speech recognized`.
- The mute code calls `wpctl` synchronously; a hanging `wpctl` can stall the server for seconds. See [Mute while recording](#mute-while-recording) for the by-design cases.
- Hallucination filters are heuristics: Whisper can still produce a wrong or invented phrase on noise.
