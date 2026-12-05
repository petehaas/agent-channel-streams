# Real-time voice for Standard Agents, using LiveKit

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node >= 22](https://img.shields.io/badge/node-%3E%3D22-5FA04E)](packages/livekit-host/package.json)
[![@livekit/rtc-node 1.2.3](https://img.shields.io/badge/%40livekit%2Frtc--node-1.2.3-1FD5F9)](packages/livekit-host/package.json)
[![@standardagents/spec 0.45.13](https://img.shields.io/badge/%40standardagents%2Fspec-0.45.13-8A63D2)](agent/package.json)

**The same Standard Agent that answers a text chat holds a real-time voice conversation in a LiveKit room — and never touches LiveKit.**

[![Watch the demo: a call with the voice concierge, including an order lookup, a tracking map, and a delivery change confirmed by voice](https://img.youtube.com/vi/QPpYQCdRiy8/maxresdefault.jpg)](https://www.youtube.com/watch?v=QPpYQCdRiy8)

▶︎ **[Watch the demo call](https://www.youtube.com/watch?v=QPpYQCdRiy8)** — order lookup, a tracking map, a delivery change confirmed out loud, and barge-in.

An independent project built on the [Standard Agent Specification](https://standardagentspec.org) 0.2.0. It is not affiliated with Standard Agents or LiveKit.

## Why this exists

Specs get adopted when someone builds the thing the spec was supposed to make possible, and reports back what was missing. Voice is a good test, because it looks like a special case and turns out not to be one: it is a channel, like text chat, and the spec's existing primitives are enough to carry it.

So this repo takes voice as far as it goes on today's spec — a real call, with barge-in and live transcription — and names the one place the spec needs to grow. That is also the path from here to IVR replacement, phone support, and anything else a person talks to.

## Results at a glance

Measured on real calls with Deepgram speech, from the end of the caller's speech to the start of the agent's reply, on a turn that looks an order up:

| Reply model | Caller stops → agent's first audio |
| --- | --- |
| `minimax/minimax-m3.1-flash` via OpenRouter — the default | **1.6–2.0 s** |
| `gpt-6-luna`, OpenAI directly | about 3.2 s |
| `google/gemini-2.5-flash-lite` via OpenRouter | 13.6 s |

The reply model is the largest share of each turn. Barge-in is separate and host-side: playback stops in about 240 ms and the TTS request is cancelled upstream. Full table, including `claude-haiku-5.5`, and why a time-to-first-token test did not predict any of this: [The reply model](#the-reply-model).

## Related

- **The spec change this work asks for:** [standardagents/spec#70 — Handlers: optional `onStreamChunk` to receive the other side's reply while it is generated](https://github.com/standardagents/spec/issues/70). Today a reply is spoken only once it is fully written; streaming deltas to a handler would let TTS start on the first sentence.
- **The write-up:** [Giving a Standard Agent a Voice: Why the Spec Needs Real-World Demos](https://conversationcurve.com/standard-agent-voice-livekit/).

## What this is

A **voice channel** for Standard Agents: the same agent that answers a text chat holds a real-time voice conversation in a [LiveKit](https://livekit.io) room. The agent never touches LiveKit. Audio moves through the spec's **runtime streams** (`state.runtimeStreams.open()`) to a small **execution host** that connects them to the LiveKit room.

The Standard Agent Specification has no voice support today. This repo shows that the existing primitives are enough to build it, and where a spec-level voice capability could start:

- **A channel is how side B reaches a person.** The spec gives an agent two sides, each a human, a prompt, or a handler. Text chat is the built-in channel: `sideB: { human: true }`. The voice channel puts a handler on side B that speaks and listens, and adds what text can't do, like barge-in and cards on the caller's screen. Side A, the prompt and its tools, is the same on either channel.
- **"Channel" is this repo's word, not the spec's.** It names a pattern built from spec parts (a side B handler plus runtime streams), not a new spec concept. Likewise, "room" here always means a LiveKit room, not a spec user room (`defineUserRoom`).
- **Only spec APIs on the agent side.** The voice code uses `ThreadState` from the spec (runtime streams, thread values, messages, env), so it should run on any runtime that implements runtime streams.
- **Capability names are a proposal.** The spec treats capability names as opaque and defines none for audio. `voice.speak`, `voice.listen`, and the rest are this repo's contract, offered as a starting point for a shared vocabulary ([docs/bridge-protocol.md](docs/bridge-protocol.md)).

![One voice turn in 12 steps: the caller's browser, LiveKit, and the execution host; inside the Standard Agents Builder runtime, the Standard Agent voice_concierge is both sides together: side A (the order_support prompt, whose reply model is MiniMax M3.1 Flash through OpenRouter) and side B (the voice_caller handler, the only part that touches audio) exchange text only through thread messages. Tool cards reach the screen over the voice.show runtime stream.](diagrams/voice-architecture.png)

The diagram is drawn by [diagrams/voice-architecture.py](diagrams/voice-architecture.py); edit that and regenerate the SVG.

## How a turn works

The Standard Agent is `voice_concierge`, and it is both sides together. The spec gives every agent exactly two sides; the runtime alternates turns between them and the thread holds what they say.

1. **Side A** is an ordinary prompt (`order_support`). It reads a transcript and writes a short text reply. It doesn't know it's on a call.
2. **Side B** is a handler (`voice_caller`), which is deterministic code with no model. On each reply it:
   - calls TTS from the Worker and **pipes the PCM into a** `voice.speak` **stream** as it arrives, so playback starts before synthesis ends;
   - opens `voice.listen` and reads the caller's next utterance back as PCM. With Deepgram, that audio is **transcribed live while the caller is still talking**, so the end of their turn leaves only a short flush;
   - keeps listening when the words trail off ("Okay, and…"), so a pause mid-sentence is not answered as a whole turn;
   - injects the transcript as side B's message, which starts side A's next turn.
3. The **host** plays audio into the room, runs Silero voice activity detection on the caller's mic, decides where the caller's turn ends, and handles barge-in.

A reply that also calls a tool ("Let me check that." plus `lookup_order`) is a preamble: side B speaks it but does not listen, because side A's real reply is still coming.

### Barge-in

If the caller talks over the agent, the host stops playback within about 240 ms and ends the speak stream with a report of how much audio was heard. The runtime's next write then fails, **which cancels the TTS request upstream**. The handler rewrites the interrupted reply in thread history to what the caller actually heard ("Welcome to the demo —"), keeping the full text in metadata. That way the model never believes it said things the caller didn't hear. The interrupting words carry into the next listen turn.

### Why split it this way

- **The agent package owns its vendor choices.** STT, TTS, and the LLM are all picked in agent code, the same way a Standard Agent pins its model. The host holds no provider keys.
- **The host is generic media plumbing.** It moves bytes and makes timing decisions (VAD, endpointing, barge-in) that must happen next to the audio, not across a network hop.
- **Switching channels is one line.** Swap `voice_caller` for `{ human: true }` and the same prompt works as a text chat.

## Quick start

You need Node 22+, a LiveKit project ([LiveKit Cloud](https://cloud.livekit.io) works on the free tier), an [OpenRouter](https://openrouter.ai) API key for the reply model, and an OpenAI API key for speech. Speech can instead use a [Deepgram](https://deepgram.com) key for the lowest latency (see [Choosing speech providers](#choosing-speech-providers)).

### 1. Create a LiveKit project (free)

LiveKit carries the audio between the caller's browser and the agent. The free tier of LiveKit Cloud is enough for this demo.

1. Sign up at [cloud.livekit.io](https://cloud.livekit.io) and create a project. Any name works.
2. In the project, open **Settings → API keys** and select **Create key** (or open the key the project already has).
3. Copy three values. You'll paste them into `host/.env` in step 3:
   - **URL**: looks like `wss://your-project-abc123.livekit.cloud`
   - **API key**: starts with `API`
   - **API secret**: shown next to the key. Treat it like a password.

### 2. Start the agent

From the repo root, install everything once. This also builds the two packages in `packages/`.

```bash
npm install
cd agent
cp .dev.vars.example .dev.vars
```

Fill in `.dev.vars`. For the key, run `openssl rand -hex 16` in a terminal and paste the 32-character output; the file does not run commands.

```dotenv
ENCRYPTION_KEY=<output of openssl rand -hex 16>
SUPER_ADMIN_PASSWORD=<a password you choose>  # local admin UI only
OPENROUTER_API_KEY=sk-or-...   # the reply model
OPENAI_API_KEY=sk-...          # speech, unless you choose another provider
# DEEPGRAM_API_KEY=...         optional, for the fastest turns
```

```bash
npm run dev    # http://127.0.0.1:5173, sign in as "admin" with that password
```

### 3. Start the host

Leave the agent running. In a second terminal, from the repo root:

```bash
cd host
cp .env.example .env
```

Open `host/.env` and fill in four values: the password you chose in step 2, and the three LiveKit values from step 1.

```dotenv
SA_ADMIN_PASSWORD=<the SUPER_ADMIN_PASSWORD from agent/.dev.vars>
LIVEKIT_URL=wss://your-project-abc123.livekit.cloud
LIVEKIT_API_KEY=API...
LIVEKIT_API_SECRET=<your API secret>
```

`.env` is ignored by git, so these never leave your machine. Then run:

```bash
npm run probe           # optional: checks the stream plumbing, no LiveKit or API calls
npm start               # first copies the speech keys from agent/.dev.vars into the runtime
```

`npm start` creates a thread, attaches as its execution host, joins a LiveKit room, and prints a link:

```
  Open the support desk:
  http://127.0.0.1:8787/
```

Open it and press Start call. The page asks for the microphone only and shows the agent's orb. When the agent asks, say a three-digit order number. The demo has five:

| Order | Item | Status |
| --- | --- | --- |
| 111 | Linen throw blanket | In process |
| 222 | Ceramic pour-over set | Shipped |
| 333 | Wool overcoat | Delivered |
| 444 | Stoneware dinner plates | In process |
| 555 | Beeswax pillar candles | Shipped |

"111", "one one one", "triple one", and "one eleven" all work. The order card appears on the page, and you can ask follow-ups (when it arrives, where it ships, what it cost) or give another number. To add orders, edit `ORDERS` in `agent/src/orders.ts`.

Then try more than a status check:

- **"Where is it right now?"** shows a map of the route, where the package is, and the carrier's scan history (222 and 555 are on the road).
- **"Can you deliver it Monday and leave it at the side door?"** puts the change on screen and asks you to confirm. Say "yes" and the card updates.
- **"I'd like to return it."** on a delivered order (333) starts a return and shows a return code.

Changes take two steps. The model can only propose one (`request_delivery_change`, `request_return`). `confirm_change` applies it, and only when the caller's own latest words are a clear yes; `cancel_change` drops it on a no and clears it from the screen; the code checks the transcript, not the model's reading of it. Code also enforces the rules: no earlier delivery than planned, no Sundays, at most ten days out, and returns only once delivered. The admin UI's thread view shows the transcript and tool calls as you talk, and the host terminal logs every speak, listen, and order card.

`npm run probe` output looks like this:

```json
{
  "speak":  { "ok": true, "playedMs": 600, "totalMs": 600, "interrupted": false, "firstAudioMs": 16 },
  "listen": { "ok": true, "bytes": 51200, "speechMs": 1600 },
  "unknownCapability": { "code": "refused", "error": "This execution host has no \"voice.does_not_exist\" capability." }
}
```

## The support desk

| | |
| --- | --- |
| ![The desk before a call: the orb, a hint toast with the demo order numbers, and the Start call button](screenshots/1-ready.png) | ![Order 111 on screen: the linen throw blanket card with photo, status steps, and arrival date, beside the speaking orb](screenshots/2-order-card.webp) |
| **Ready.** The hint toast lists the demo orders. | **Lookup.** `lookup_order` puts the order card on screen. |
| ![Tracking for order 111: a map of the route from Louisville to Brooklyn, the tracking number, and the scan history](screenshots/3-tracking-map.png) | ![A proposed change for order 444, leave it by the driveway, waiting in an amber Change this delivery box above the order card](screenshots/4-confirm-change.png) |
| **Tracking.** `track_package` draws the route and scan history. | **Confirm.** A proposed change waits on screen for the caller's yes. |

The desk at `http://127.0.0.1:8787/` is the caller's side of the call. It asks for the microphone only and shows:

- **the agent's orb**, a video track the host renders, with an audio-reactive ring drawn in the browser (amber while the agent speaks, cyan while you do);
- **live captions** for both sides. A reply you talked over is marked as interrupted;
- **the response time** of each turn in the header: from the end of your turn to the agent's first audio, which is the gap the caller actually hears. Green under 1.2 s, amber under 2 s;
- **a hint toast** with the demo order numbers, until the call gets going;
- **the order card**, when `lookup_order` finds one, updated after a confirmed change;
- **the tracking card**, a route map and scan timeline from `track_package`. The map is drawn in the page, with no map service or key;
- **a confirmation box** while a change waits for the caller's yes.

The carrier, "Parcelway", is fictional.

Captions and timings travel as LiveKit data packets on the `sa-voice.events` topic. Nothing in the call depends on them.

## Configuration

### Choosing speech providers

Speech is separate from the reply model: every setup below also needs `OPENROUTER_API_KEY` for side A's reply model (see [The reply model](#the-reply-model)). OpenRouter is not used for speech, because it has no live transcription.

| Setup | Keys | Feel |
| --- | --- | --- |
| OpenAI STT + TTS (default) | `OPENAI_API_KEY` | Simplest. Steerable, expressive voice. Transcribes only after the caller stops talking, so it is the slowest. |
| Deepgram STT + TTS | `DEEPGRAM_API_KEY` | Fastest. Live transcription and about 0.3 s to first audio. With the MiniMax reply model, 1.6–2.0 s from the end of the caller's speech to the reply, lookups included. |
| ElevenLabs TTS | `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` | Most expressive voices. |
| xAI STT + TTS | `XAI_API_KEY` | Live transcription like Deepgram (0.12–0.44 s after the caller stopped, in our call), 25 Grok voices, and speech tags such as `[laugh]`. |

OpenAI speech and ElevenLabs have not been timed with the MiniMax reply model yet.

Put keys in `agent/.dev.vars`; `npm start` in `host/` copies them into the runtime as instance variables. Choose providers in `host/.env`, which passes the choice (never a key) to the thread:

```bash
VOICE_STT_PROVIDER=deepgram
VOICE_TTS_PROVIDER=deepgram
```

If a live socket (Deepgram or xAI) fails during a turn, that turn falls back to the same provider's batch endpoint. The `voice_heard` event reports `sttMode: live | batch`.

### Speech settings

These are agent-side, read through `state.env()`, so they can be set per instance, per user, or per thread:

| Variable | Values | Default |
| --- | --- | --- |
| `VOICE_STT_PROVIDER` | `openai`, `deepgram`, `xai` | `openai` |
| `VOICE_TTS_PROVIDER` | `openai`, `elevenlabs`, `deepgram`, `xai` | `openai` |
| `VOICE_STT_LANGUAGE` | language code | `en` (short clips are otherwise often transcribed as another language) |
| `VOICE_STT_KEYTERMS` | comma-separated words | `Harbor Goods, order number`. Passed to OpenAI as a prompt and to Deepgram and xAI as `keyterm` |
| `OPENAI_TTS_INSTRUCTIONS` | delivery direction | a warm, upbeat support voice |
| `OPENAI_STT_MODEL`, `OPENAI_TTS_MODEL`, `OPENAI_TTS_VOICE` | | `gpt-4o-mini-transcribe`, `gpt-4o-mini-tts`, `coral` |
| `DEEPGRAM_MODEL`, `DEEPGRAM_TTS_MODEL` | | `nova-3`, `aura-2-thalia-en` |
| `ELEVENLABS_MODEL` | | `eleven_flash_v2_5` |
| `XAI_STT_MODEL`, `XAI_TTS_VOICE` | | `grok-voice-transcribe-2.0`, `eve`. xAI TTS speaks in `VOICE_STT_LANGUAGE` |

### The reply model

Side A's reply model is the largest share of each turn's delay. The demo uses MiniMax M3.1 Flash through OpenRouter (`agent/agents/models/voice_openrouter.ts`), with OpenRouter's `sort: 'latency'` routing. To use OpenAI directly instead, set the `order_support` prompt's `model` to `voice_fast` (`gpt-6-luna`).

Measured on real calls with Deepgram speech, from the end of the caller's speech to the start of the agent's reply:

| Reply model | Order lookup turn | Notes |
| --- | --- | --- |
| `minimax/minimax-m3.1-flash` via OpenRouter (default) | 1.6–2.0 s | Followed the prompt, including the two-step change |
| `gpt-6-luna`, OpenAI directly | about 3.2 s | |
| `anthropic/claude-haiku-5.5` via OpenRouter | about 4.7 s | Misread one tracking scan |
| `google/gemini-2.5-flash-lite` via OpenRouter | 13.6 s | Left a "[Your Name]" placeholder and looked the order up twice |

A quick time-to-first-token test did not predict these: Flash Lite was fastest there. Try a new model on a real call before switching.

### Turn taking

These are host-side, in `host/.env`:

| Variable | Default | Notes |
| --- | --- | --- |
| `VAD_THRESHOLD` | `0.5` | Silero speech probability. Raise it if background noise interrupts the agent |
| `TURN_MIN_SPEECH_MS` | `240` | Speech needed before a turn starts (filters clicks and coughs) |
| `TURN_PREROLL_MS` | `300` | Audio kept from before the detected start |
| `BARGE_IN` / `BARGE_IN_MS` | `on` / `480` | Turn off for speakerphones without echo cancellation |
| `VAD_MARGIN_DB`, `VAD_MIN_SPEECH_DB` | `12`, `-48` | Only used by the loudness fallback, if Silero fails to load |

The end-of-turn silence window (400 ms) and the trailing-word check are chosen by the agent, in `packages/voice/src/turn.ts`, because how long to wait is a conversation-design decision.

## Packages

The voice channel is two reusable npm packages. The demo in `agent/` and `host/` is built on them, and any other Standard Agent can be too.

| Package | Side | What it gives you |
| --- | --- | --- |
| [`@agent-channel-streams/voice`](packages/voice) | runtime (agent code) | the `voice_caller` side B handler, the `end_call` tool, speak / listen / show / caption / hangup over runtime streams, STT and TTS providers, and the `livekit.*` capability protocol (`@agent-channel-streams/voice/protocol`) |
| [`@agent-channel-streams/livekit-host`](packages/livekit-host) | execution host (Node) | `startVoiceHost()`: creates a thread, serves the `livekit.*` capabilities, joins the LiveKit room, and runs Silero VAD, endpointing, and barge-in |

These are helper libraries, not packed agent packages, so they don't use the spec's `standardagent-` name prefix or `standardagent` keyword; those mark agent packages for runtime discovery. The demo agent could be packed as one later.

The voice package uses only `ThreadState` APIs from the spec plus `fetch` and `WebSocket`, so it isn't tied to one runtime. The host is tied to one today: the spec doesn't yet define how an execution host attaches to a runtime, so it uses Standard Agents Builder's bridge ([docs/bridge-protocol.md](docs/bridge-protocol.md)).

Versions: `@standardagents/spec` 0.45.10, the npm package these build against, implements Standard Agent Specification 0.2.0.

## Layout

`agent/agents/` follows the Standard Agents Builder's standard layout: one folder per kind of definition (`agents/`, `handlers/`, `prompts/`, `tools/`, `models/`), discovered by the Builder's Vite plugin. That is why the path reads `agent/agents/agents/`. Keeping the standard layout means the agent package looks like any other Standard Agents project.

```
packages/voice/                      @agent-channel-streams/voice (runtime side)
  src/protocol.ts                      the capability contract, shared with the host
  src/turn.ts                          one voice turn: speak, listen, transcribe, inject
  src/streams.ts                       runtime side of speak / listen / show / caption / hangup
  src/providers.ts, src/config.ts      OpenAI, Deepgram, ElevenLabs, xAI; chosen from thread env
  src/definitions.ts                   voice_caller handler and end_call tool options
packages/livekit-host/               @agent-channel-streams/livekit-host (execution host)
  src/host.ts                          startVoiceHost()
  src/bridge.ts                        execution-host side of the runtime stream protocol
  src/capabilities/                    speak (playback + barge-in), listen (endpointing), show, caption, hangup
  src/mic.ts, src/silero.ts, src/vad.ts  20 ms framing, Silero VAD, loudness fallback, pre-roll
  src/room.ts, src/events.ts           LiveKit room, orb track, caller mic, captions and timing
agent/                               demo: Standard Agents Builder project
  agents/agents/voice_concierge.ts     the agent: side A order_support prompt + side B voice_caller handler
  agents/handlers/voice_caller.ts      wraps the package's handler
  agents/prompts/order_support.ts      side A: spoken-style prompt; knows about interruptions
  agents/models/voice_openrouter.ts    the reply model (OpenRouter); voice_fast.ts is OpenAI directly
  agents/tools/                        lookup_order, track_package, request_delivery_change,
                                       request_return, confirm_change, cancel_change, end_call
  agents/agents/stream_probe.ts        keyless self-test agent
  src/orders.ts                        the demo order book and spoken-number parsing
  src/fulfillment.ts                   tracking routes, spoken-day parsing, change and return rules
  src/call-state.ts                    the order on screen, saved changes, and the pending change
host/                                demo: runs startVoiceHost() and serves the caller's page
  src/index.ts, src/config.ts          wiring and host/.env settings
  src/desk.ts, desk/                   the support desk page
docs/bridge-protocol.md              how a host attaches to Builder, and spec notes
```

## Tests

```bash
npm test          # 47 tests across packages/livekit-host and host, a few seconds
npm run typecheck
```

The suite runs the agent's real runtime-side stream code against the host's real bridge client over a WebSocket. A mock runtime copies the Builder's stream semantics. It covers playback, barge-in with TTS cancellation, pre-roll after an interruption, endpointing, silence timeouts, refused capabilities, runtime aborts, TTS failures, Silero on recorded speech, order lookup and spoken-number parsing, Deepgram and xAI live transcription against fake sockets (including fallback), and the turn-level guards (trailing words, tool preambles, duplicated replies).

`npm run probe` checks the stream plumbing against a real Builder dev server without LiveKit or any API calls.

## Limitations and next steps

- **The reply is spoken only once it is fully written.** Side B receives side A's message when it completes, so TTS cannot start on the first sentence. Streaming message deltas to handlers would be a useful spec addition.
- **A lookup costs two model calls**: one to call the tool, one to phrase the result.
- **The trailing-word check is a heuristic.** A pause after a complete-sounding phrase still ends the turn. LiveKit's semantic turn detector would be the production choice.
- **Live STT is Deepgram and xAI only.** OpenAI transcribes after the turn ends.
- **The interrupted-reply estimate is proportional.** It uses played time over total audio time. TTS word timestamps would make it exact.
- **One caller per room** and one call per host process.
- **The bridge protocol is the Builder's, not the spec's.** See [docs/bridge-protocol.md](docs/bridge-protocol.md).
- The Standard Agents Builder runtime is licensed for local development and for production on Standard Agents hosting. This demo runs locally.

## Third-party components

- [Silero VAD](https://github.com/snakers4/silero-vad) (`packages/livekit-host/models/silero_vad.onnx`), MIT license.
- The product photos in `host/desk/products/` are AI-generated for this demo and are shared under the repository's MIT license.
- `@livekit/noise-cancellation-node` filters background noise on the caller's mic. It works with LiveKit Cloud; elsewhere the host logs a warning and continues without it.

## License

MIT

## About the author

**Pete Haas** — voice AI builder, CTO at [WellSaid AI](https://wellsaid.ai). I design, build and ship conversational systems that real people call, talk to and rely on.

[conversationcurve.com](https://conversationcurve.com) · [LinkedIn](https://www.linkedin.com/in/petehaas1) · [X](https://x.com/PeteHaas)
