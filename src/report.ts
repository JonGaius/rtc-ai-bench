import type { CallSample } from './call'

export type Phase = 'ai-only' | 'call-only' | 'call+ai'

export type Sample = {
  t: number
  phase: Phase
  /** sum of every Electron process, in % of one core */
  cpuTotal: number
  cpuByType: Record<string, number>
  memMB: number
  call: CallSample | null
  /** inference runs that finished during this second */
  inference: { runs: number; meanMs: number; maxMs: number }
}

export type PhaseSummary = {
  phase: Phase
  seconds: number
  cpuMean: number
  memMax: number
  recvFpsMedian: number | null
  droppedTotal: number | null
  freezes: number | null
  /** share of seconds where the encoder said it was limited by CPU */
  cpuLimitedShare: number | null
  encodeMsMedian: number | null
  jitterMsMedian: number | null
  inferenceRuns: number
  inferenceP50: number | null
  inferenceP95: number | null
}

const median = (xs: number[]) => quantile(xs, 0.5)

export function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const i = (s.length - 1) * q
  const lo = Math.floor(i)
  const hi = Math.ceil(i)
  return s[lo] + (s[hi] - s[lo]) * (i - lo)
}

const round = (x: number | null, d = 1) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d)

export function summarize(samples: Sample[], inferenceMs: Record<Phase, number[]>): PhaseSummary[] {
  const phases: Phase[] = ['ai-only', 'call-only', 'call+ai']
  return phases
    .map((phase) => {
      const ss = samples.filter((s) => s.phase === phase)
      const calls = ss.map((s) => s.call).filter((c): c is CallSample => !!c)
      const inf = inferenceMs[phase]
      return {
        phase,
        seconds: ss.length,
        cpuMean: round(ss.reduce((n, s) => n + s.cpuTotal, 0) / Math.max(1, ss.length))!,
        memMax: Math.max(0, ...ss.map((s) => s.memMB)),
        recvFpsMedian: calls.length ? round(median(calls.map((c) => c.recvFps))) : null,
        droppedTotal: calls.length ? calls.reduce((n, c) => n + c.dropped, 0) : null,
        freezes: calls.length ? Math.max(...calls.map((c) => c.freezes)) - Math.min(...calls.map((c) => c.freezes)) : null,
        cpuLimitedShare: calls.length ? round(calls.filter((c) => c.qualityLimitation === 'cpu').length / calls.length, 2) : null,
        encodeMsMedian: calls.length ? round(median(calls.map((c) => c.encodeMs))) : null,
        jitterMsMedian: calls.length ? round(median(calls.map((c) => c.jitterMs))) : null,
        inferenceRuns: inf.length,
        inferenceP50: round(quantile(inf, 0.5)),
        inferenceP95: round(quantile(inf, 0.95)),
      }
    })
    .filter((p) => p.seconds > 0)
}
