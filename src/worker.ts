import type { WorkerConfig, WorkerMessage } from '../electron/inference'

export type { WorkerConfig, WorkerMessage }

/** the renderer's end of the MessagePort to the inference utility process */
let port: MessagePort | null = null
const listeners = new Set<(m: WorkerMessage) => void>()
const waiting: ((p: MessagePort) => void)[] = []

window.addEventListener('message', (e) => {
  if (e.data !== 'bench:port' || !e.ports[0]) return
  port = e.ports[0]
  port.onmessage = (m) => listeners.forEach((l) => l(m.data as WorkerMessage))
  waiting.splice(0).forEach((w) => w(port!))
})

function ready(): Promise<MessagePort> {
  return port ? Promise.resolve(port) : new Promise((r) => waiting.push(r))
}

export async function startWorker(config: WorkerConfig) {
  ;(await ready()).postMessage({ type: 'start', config })
}

export async function stopWorker() {
  ;(await ready()).postMessage({ type: 'stop' })
}

export function onWorker(l: (m: WorkerMessage) => void) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
