# rtc-ai-bench

**What does an AI model cost a live video call — and what does the call cost the model — on the machines people actually have?**

`rtc-ai-bench` runs a real WebRTC call and an inference workload side by side in an Electron app, and measures both, phase by phase:

| phase | what runs |
|---|---|
| `ai-only` | the model alone — its baseline latency |
| `call-only` | the video call alone — its baseline fps, encode time, CPU |
| `call+ai` | both at once — what each one loses to the other |

It exists because real-time AI features (live captions, speech translation, transcription) are usually benchmarked on their own, on fast hardware. In a teleconsultation on a modest laptop, the model and the video encoder fight for the same CPU. This tool makes that fight measurable.

![rtc-ai-bench running the "call + model" phase: sent and received video, live CPU per process, encoder state and inference time](docs/bench-running.png)

## First result (one run, Intel i5-6267U, 2 cores / 4 threads, macOS 12)

Synthetic workload (192×192 matmul × 4, one run per second), 360p @ 24 fps call, 10 s per phase:

| phase | received fps | inference p50 | inference p95 |
|---|---|---|---|
| ai-only | — | 180 ms | 223 ms |
| call-only | 23 | — | — |
| call+ai | 23 | **487 ms** | **1 106 ms** |

The call kept its frame rate; **the model got 2.7× slower, and its tail 5× slower.** That is the latency a user would feel between speaking and seeing the translation. A single short run — it shows what the tool measures, not a conclusion.

## How it works

```
┌──────────────────────── Electron ─────────────────────────┐
│ renderer                         utility process          │
│  loopback WebRTC call   MessagePort  inference worker     │
│  (2 peer connections) ◄──────────► synthetic | ONNX model │
│  getStats() every 1 s               one run every N ms    │
│                                                           │
│ main: app.getAppMetrics() every 1 s → CPU / memory of     │
│       every process (browser, GPU, renderer, inference)   │
└───────────────────────────────────────────────────────────┘
```

- **The call** — two `RTCPeerConnection`s in one page. The video is a synthetic, always-moving canvas so results are comparable between machines (or the camera, if you prefer).
- **The model** — runs in an Electron `utilityProcess`, the way a desktop app would ship it, never on the UI thread. Runs never queue up: a slow machine shows as long runs, not as a backlog.
- **The numbers** — per second: CPU and memory per process, received fps, dropped frames, freezes, the encoder's `qualityLimitationReason` (does it say *cpu*?), encode time per frame, audio jitter, inference time. The first 3 s of each phase are discarded as warm-up.
- **The report** — a JSON file (machine, settings, per-phase summary, every sample) saved to `~/Documents/rtc-ai-bench/`.

## Run it

```bash
pnpm install
pnpm dev
```

Then pick a resolution, a workload, and press **run the bench**.

### With a real model

```bash
pnpm add onnxruntime-node
```

Choose **ONNX model**, give the path to a `.onnx` file, the input shape (e.g. `1,80,500` for 5 s of 80-bin log-mel features) and the number of threads. The worker feeds it random input of that shape.

## Requirements

- Node 20+, pnpm
- Electron 37 is pinned on purpose: it is the last line that still runs on macOS 12, and the point of this tool is older machines.

## Roadmap

- [ ] network conditions during the call (bandwidth, delay, loss) — via [netsim-webrtc](https://github.com/JonGaius/netsim-webrtc)
- [ ] audio-driven workload: feed the model the call's real microphone audio, chunked by a VAD
- [ ] thread / priority sweeps in one run, and a comparison view across reports
- [ ] CLI mode for unattended runs

## Context

Built as groundwork for lightweight speech translation inside teleconsultation for under-served communities (French ↔ Dioula, Burkina Faso), where the AI has to share a modest machine with the video call.

## License

[Apache-2.0](LICENSE) © 2026 Jonathan Gaius Kambire
