import { useEffect, useRef, useState } from 'react'
import { startCall, type Call, type CallOptions, type CallSample } from './call'
import { onWorker, startWorker, stopWorker, type WorkerConfig } from './worker'
import { summarize, type Phase, type PhaseSummary, type Sample } from './report'
import type { Machine, ProcessMetric } from '../electron/preload'

const PLAN: { phase: Phase; call: boolean; ai: boolean; label: string }[] = [
  { phase: 'ai-only', call: false, ai: true, label: 'model alone' },
  { phase: 'call-only', call: true, ai: false, label: 'call alone' },
  { phase: 'call+ai', call: true, ai: true, label: 'call + model' },
]
const WARMUP_MS = 3000

const RESOLUTIONS: Record<string, [number, number]> = { '360p': [640, 360], '720p': [1280, 720] }

export default function App() {
  const [machine, setMachine] = useState<Machine | null>(null)
  const [res, setRes] = useState('360p')
  const [fps, setFps] = useState(24)
  const [camera, setCamera] = useState(false)
  const [phaseSeconds, setPhaseSeconds] = useState(30)
  const [worker, setWorker] = useState<WorkerConfig>({ workload: 'synthetic', intervalMs: 1000, size: 192, reps: 4, threads: 2, inputShape: [1, 80, 500] })

  const [running, setRunning] = useState(false)
  const [phase, setPhase] = useState<Phase | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [live, setLive] = useState<Sample | null>(null)
  const [summary, setSummary] = useState<PhaseSummary[] | null>(null)
  const [log, setLog] = useState<string[]>([])
  const [savedTo, setSavedTo] = useState<string | null>(null)

  const local = useRef<HTMLVideoElement>(null)
  const remote = useRef<HTMLVideoElement>(null)
  const call = useRef<Call | null>(null)
  const phaseRef = useRef<Phase | null>(null)
  const phaseStart = useRef(0)
  const samples = useRef<Sample[]>([])
  const infMs = useRef<Record<Phase, number[]>>({ 'ai-only': [], 'call-only': [], 'call+ai': [] })
  const infSecond = useRef<number[]>([])
  const abort = useRef(false)
  const reportRef = useRef<unknown>(null)

  const say = (m: string) => setLog((l) => [...l.slice(-30), `${new Date().toLocaleTimeString()}  ${m}`])

  useEffect(() => {
    window.bench.machine().then(setMachine)
    const offExit = window.bench.onWorkerExit((code) => say(`inference worker exited (${code})`))
    const offWorker = onWorker((m) => {
      if (m.type === 'ready') say(`worker ready · ${m.workload} · ${m.detail ?? ''}`)
      else if (m.type === 'error') say(`worker error · ${m.message}`)
      else if (m.type === 'tick') {
        infSecond.current.push(m.ms)
        const p = phaseRef.current
        if (p && Date.now() - phaseStart.current > WARMUP_MS) infMs.current[p].push(m.ms)
      }
    })
    // main sends process metrics every second: that is our clock
    const offMetrics = window.bench.onMetrics(async ({ t, metrics }) => {
      const s = await buildSample(t, metrics)
      setLive(s)
      if (phaseRef.current && t - phaseStart.current > WARMUP_MS) samples.current.push(s)
    })
    return () => {
      offExit()
      offWorker()
      offMetrics()
    }
  }, [])

  async function buildSample(t: number, metrics: ProcessMetric[]): Promise<Sample> {
    const cpuByType: Record<string, number> = {}
    for (const m of metrics) {
      const k = m.type === 'Utility' && m.name.includes('inference') ? 'Inference' : m.type
      cpuByType[k] = Math.round(((cpuByType[k] ?? 0) + m.cpu) * 10) / 10
    }
    let c: CallSample | null = null
    if (call.current) c = await call.current.sample().catch(() => null)
    const inf = infSecond.current.splice(0)
    return {
      t,
      phase: phaseRef.current ?? 'ai-only',
      cpuTotal: Math.round(metrics.reduce((n, m) => n + m.cpu, 0) * 10) / 10,
      cpuByType,
      memMB: metrics.reduce((n, m) => n + m.memMB, 0),
      call: c,
      inference: { runs: inf.length, meanMs: inf.length ? Math.round(inf.reduce((a, b) => a + b, 0) / inf.length) : 0, maxMs: Math.round(Math.max(0, ...inf)) },
    }
  }

  async function ensureCall(on: boolean) {
    if (on && !call.current) {
      const [width, height] = RESOLUTIONS[res]
      const opts: CallOptions = { width, height, fps, camera }
      call.current = await startCall(opts)
      if (local.current) local.current.srcObject = call.current.local
      if (remote.current) remote.current.srcObject = call.current.remote
    } else if (!on && call.current) {
      call.current.stop()
      call.current = null
      if (local.current) local.current.srcObject = null
      if (remote.current) remote.current.srcObject = null
    }
  }

  async function run() {
    abort.current = false
    samples.current = []
    infMs.current = { 'ai-only': [], 'call-only': [], 'call+ai': [] }
    setSummary(null)
    setSavedTo(null)
    setRunning(true)
    say(`run started · ${PLAN.length} phases × ${phaseSeconds}s`)
    try {
      for (const step of PLAN) {
        if (abort.current) break
        await ensureCall(step.call)
        if (step.ai) await startWorker(worker)
        else await stopWorker()
        phaseRef.current = step.phase
        phaseStart.current = Date.now()
        setPhase(step.phase)
        say(`phase · ${step.label}`)
        for (let s = 0; s < phaseSeconds && !abort.current; s++) {
          setElapsed(s)
          await new Promise((r) => setTimeout(r, 1000))
        }
      }
    } catch (e) {
      say(`error · ${(e as Error).message}`)
    }
    phaseRef.current = null
    setPhase(null)
    await stopWorker()
    await ensureCall(false)
    const sum = summarize(samples.current, infMs.current)
    setSummary(sum)
    reportRef.current = {
      tool: 'rtc-ai-bench',
      version: '0.1.0',
      date: new Date().toISOString(),
      machine,
      config: { resolution: res, fps, camera, phaseSeconds, warmupSeconds: WARMUP_MS / 1000, worker },
      summary: sum,
      samples: samples.current,
    }
    setRunning(false)
    say(abort.current ? 'run stopped' : 'run finished')
  }

  const save = async () => {
    if (!reportRef.current) return
    setSavedTo(await window.bench.save(reportRef.current))
  }

  const set = (patch: Partial<WorkerConfig>) => setWorker((w) => ({ ...w, ...patch }))

  return (
    <div className="app">
      <header>
        <h1>
          rtc-ai-bench <small>v0.1</small>
        </h1>
        <p className="machine">
          {machine ? `${machine.cpu} · ${machine.cores} threads · ${machine.ramGB} GB · ${machine.platform} · Chrome ${machine.chrome}` : '…'}
        </p>
      </header>

      <aside>
        <h2>call</h2>
        <label>
          resolution
          <select value={res} onChange={(e) => setRes(e.target.value)} disabled={running}>
            {Object.keys(RESOLUTIONS).map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label>
          fps
          <input type="number" min={5} max={60} value={fps} onChange={(e) => setFps(+e.target.value)} disabled={running} />
        </label>
        <label className="check">
          <input type="checkbox" checked={camera} onChange={(e) => setCamera(e.target.checked)} disabled={running} /> use the camera (default: synthetic video)
        </label>

        <h2>model</h2>
        <label>
          workload
          <select value={worker.workload} onChange={(e) => set({ workload: e.target.value as WorkerConfig['workload'] })} disabled={running}>
            <option value="synthetic">synthetic (matmul)</option>
            <option value="onnx">ONNX model</option>
          </select>
        </label>
        <label>
          one run every (ms)
          <input type="number" min={50} step={50} value={worker.intervalMs} onChange={(e) => set({ intervalMs: +e.target.value })} disabled={running} />
        </label>
        {worker.workload === 'synthetic' ? (
          <>
            <label>
              matrix size
              <input type="number" min={32} step={32} value={worker.size} onChange={(e) => set({ size: +e.target.value })} disabled={running} />
            </label>
            <label>
              repetitions
              <input type="number" min={1} value={worker.reps} onChange={(e) => set({ reps: +e.target.value })} disabled={running} />
            </label>
          </>
        ) : (
          <>
            <label>
              model path (.onnx)
              <input value={worker.modelPath ?? ''} onChange={(e) => set({ modelPath: e.target.value })} disabled={running} placeholder="/path/to/model.onnx" />
            </label>
            <label>
              input shape
              <input
                value={worker.inputShape?.join(',') ?? ''}
                onChange={(e) => set({ inputShape: e.target.value.split(',').map(Number).filter((n) => n > 0) })}
                disabled={running}
              />
            </label>
            <label>
              threads
              <input type="number" min={1} max={16} value={worker.threads} onChange={(e) => set({ threads: +e.target.value })} disabled={running} />
            </label>
          </>
        )}

        <h2>run</h2>
        <label>
          seconds per phase
          <input type="number" min={10} value={phaseSeconds} onChange={(e) => setPhaseSeconds(+e.target.value)} disabled={running} />
        </label>
        <div className="actions">
          {running ? (
            <button onClick={() => (abort.current = true)}>stop</button>
          ) : (
            <button className="primary" onClick={run}>
              run the bench
            </button>
          )}
          <button onClick={save} disabled={running || !summary}>
            save report
          </button>
        </div>
        {savedTo && <p className="saved">saved · {savedTo}</p>}
      </aside>

      <main>
        <div className="videos">
          <figure>
            <video ref={local} autoPlay muted playsInline />
            <figcaption>sent</figcaption>
          </figure>
          <figure>
            <video ref={remote} autoPlay muted playsInline />
            <figcaption>received</figcaption>
          </figure>
        </div>

        <div className="phases">
          {PLAN.map((p) => (
            <span key={p.phase} data-active={phase === p.phase || undefined}>
              {p.label}
              {phase === p.phase && ` · ${elapsed + 1}/${phaseSeconds}s`}
            </span>
          ))}
        </div>

        {live && (
          <dl className="live">
            <div>
              <dt>CPU, all processes</dt>
              <dd>{live.cpuTotal}%</dd>
            </div>
            {Object.entries(live.cpuByType).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}%</dd>
              </div>
            ))}
            <div>
              <dt>memory</dt>
              <dd>{live.memMB} MB</dd>
            </div>
            {live.call && (
              <>
                <div>
                  <dt>received fps</dt>
                  <dd>{live.call.recvFps}</dd>
                </div>
                <div>
                  <dt>encoder limited by</dt>
                  <dd data-warn={live.call.qualityLimitation === 'cpu' || undefined}>{live.call.qualityLimitation}</dd>
                </div>
                <div>
                  <dt>encode / frame</dt>
                  <dd>{live.call.encodeMs.toFixed(1)} ms</dd>
                </div>
                <div>
                  <dt>audio jitter</dt>
                  <dd>{live.call.jitterMs} ms</dd>
                </div>
              </>
            )}
            <div>
              <dt>inference (last second)</dt>
              <dd>{live.inference.runs ? `${live.inference.meanMs} ms` : '—'}</dd>
            </div>
          </dl>
        )}

        {summary && (
          <table className="summary">
            <thead>
              <tr>
                <th>phase</th>
                <th>CPU mean</th>
                <th>mem max</th>
                <th>fps (median)</th>
                <th>dropped</th>
                <th>freezes</th>
                <th>CPU-limited</th>
                <th>encode ms</th>
                <th>inference p50 / p95</th>
              </tr>
            </thead>
            <tbody>
              {summary.map((p) => (
                <tr key={p.phase}>
                  <td>{p.phase}</td>
                  <td>{p.cpuMean}%</td>
                  <td>{p.memMax} MB</td>
                  <td>{p.recvFpsMedian ?? '—'}</td>
                  <td>{p.droppedTotal ?? '—'}</td>
                  <td>{p.freezes ?? '—'}</td>
                  <td>{p.cpuLimitedShare === null ? '—' : `${Math.round(p.cpuLimitedShare * 100)}%`}</td>
                  <td>{p.encodeMsMedian ?? '—'}</td>
                  <td>{p.inferenceRuns ? `${p.inferenceP50} / ${p.inferenceP95} ms` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <pre className="log">{log.join('\n')}</pre>
      </main>
    </div>
  )
}
