/**
 * rtc-ai-bench — inference worker (Electron utility process)
 *
 * Runs a workload at a fixed rhythm and reports how long each run takes:
 *  - "synthetic": a float32 matrix multiplication sized like a small speech model step.
 *    No model needed — useful to compare machines and settings.
 *  - "onnx": a real ONNX model through onnxruntime-node (optional dependency:
 *    `pnpm add onnxruntime-node`), fed with random input of the given shape.
 */

import type { MessagePortMain } from 'electron'
import { performance } from 'node:perf_hooks'

export type WorkerConfig = {
  workload: 'synthetic' | 'onnx'
  /** time between two runs, ms (e.g. 2000 = one utterance every 2 s) */
  intervalMs: number
  /** synthetic: matrix size (N×N · N×N) and repetitions per run */
  size?: number
  reps?: number
  /** onnx */
  modelPath?: string
  inputName?: string
  inputShape?: number[]
  threads?: number
}

export type WorkerMessage =
  | { type: 'ready'; workload: string; detail?: string }
  | { type: 'tick'; t: number; ms: number }
  | { type: 'error'; message: string }

let port: MessagePortMain | null = null
let timer: NodeJS.Timeout | null = null
let run: (() => Promise<void>) | null = null

const send = (m: WorkerMessage) => port?.postMessage(m)

function synthetic(size: number, reps: number) {
  const a = new Float32Array(size * size).map(() => Math.random())
  const b = new Float32Array(size * size).map(() => Math.random())
  const c = new Float32Array(size * size)
  return async () => {
    for (let r = 0; r < reps; r++) {
      for (let i = 0; i < size; i++)
        for (let k = 0; k < size; k++) {
          const v = a[i * size + k]
          for (let j = 0; j < size; j++) c[i * size + j] += v * b[k * size + j]
        }
    }
  }
}

async function onnx(cfg: WorkerConfig) {
  if (!cfg.modelPath) throw new Error('modelPath is required for the onnx workload')
  const name = 'onnxruntime-node'
  // optional dependency: loaded only when asked for
  const ort = await import(/* @vite-ignore */ name).catch(() => {
    throw new Error('onnxruntime-node is not installed — run: pnpm add onnxruntime-node')
  })
  const session = await ort.InferenceSession.create(cfg.modelPath, {
    intraOpNumThreads: cfg.threads ?? 2,
    executionMode: 'sequential',
  })
  const inputName = cfg.inputName ?? session.inputNames[0]
  const shape = cfg.inputShape ?? [1, 80, 500]
  const data = new Float32Array(shape.reduce((x, y) => x * y, 1)).map(() => Math.random() * 2 - 1)
  const feeds = { [inputName]: new ort.Tensor('float32', data, shape) }
  return {
    detail: `${cfg.modelPath} · input ${inputName} [${shape.join('×')}] · ${cfg.threads ?? 2} threads`,
    fn: async () => {
      await session.run(feeds)
    },
  }
}

async function start(cfg: WorkerConfig) {
  stop()
  try {
    if (cfg.workload === 'onnx') {
      const m = await onnx(cfg)
      run = m.fn
      send({ type: 'ready', workload: 'onnx', detail: m.detail })
    } else {
      const size = cfg.size ?? 192
      const reps = cfg.reps ?? 4
      run = synthetic(size, reps)
      send({ type: 'ready', workload: 'synthetic', detail: `${size}×${size} matmul × ${reps}` })
    }
  } catch (e) {
    send({ type: 'error', message: (e as Error).message })
    return
  }
  let busy = false
  timer = setInterval(async () => {
    if (busy || !run) return // never stack runs: a slow machine shows up as long ticks, not a queue
    busy = true
    const t0 = performance.now()
    try {
      await run()
      send({ type: 'tick', t: Date.now(), ms: performance.now() - t0 })
    } catch (e) {
      send({ type: 'error', message: (e as Error).message })
    }
    busy = false
  }, cfg.intervalMs)
}

function stop() {
  if (timer) clearInterval(timer)
  timer = null
  run = null
}

process.parentPort.on('message', (e) => {
  if (e.data?.type !== 'port') return
  port = e.ports[0]
  port.on('message', (m) => {
    if (m.data?.type === 'start') void start(m.data.config as WorkerConfig)
    else if (m.data?.type === 'stop') stop()
  })
  port.start()
})
