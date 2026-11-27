import { contextBridge, ipcRenderer } from 'electron'

export type ProcessMetric = { type: string; name: string; pid: number; cpu: number; memMB: number }
export type Machine = { platform: string; arch: string; cpu: string; cores: number; ramGB: number; electron: string; chrome: string }

// a MessagePort cannot cross contextBridge: hand it to the page with window.postMessage
ipcRenderer.on('bench:port', (e) => {
  window.postMessage('bench:port', '*', e.ports)
})

const bench = {
  machine: (): Promise<Machine> => ipcRenderer.invoke('bench:machine'),
  save: (report: unknown): Promise<string> => ipcRenderer.invoke('bench:save', report),
  onMetrics: (cb: (m: { t: number; metrics: ProcessMetric[] }) => void) => {
    const l = (_e: unknown, m: { t: number; metrics: ProcessMetric[] }) => cb(m)
    ipcRenderer.on('bench:metrics', l)
    return () => {
      ipcRenderer.off('bench:metrics', l)
    }
  },
  onWorkerExit: (cb: (code: number) => void) => {
    const l = (_e: unknown, code: number) => cb(code)
    ipcRenderer.on('bench:worker-exit', l)
    return () => {
      ipcRenderer.off('bench:worker-exit', l)
    }
  },
}

export type BenchApi = typeof bench

contextBridge.exposeInMainWorld('bench', bench)
