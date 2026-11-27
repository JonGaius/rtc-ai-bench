import { app, BrowserWindow, ipcMain, MessageChannelMain, shell, utilityProcess, type UtilityProcess } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * rtc-ai-bench — main process
 *  - opens the bench window (the WebRTC call runs there)
 *  - starts the inference worker in a separate utility process
 *  - connects the two with a MessagePort (no hop through main for every message)
 *  - samples CPU / memory of every Electron process each second
 */

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))
let worker: UtilityProcess | null = null

function startWorker(win: BrowserWindow) {
  worker?.kill()
  worker = utilityProcess.fork(here('./inference.js'), [], { serviceName: 'rtc-ai-bench inference' })
  const { port1, port2 } = new MessageChannelMain()
  worker.postMessage({ type: 'port' }, [port1])
  // the renderer receives the other end (see preload.ts)
  win.webContents.postMessage('bench:port', null, [port2])
  worker.on('exit', (code) => {
    if (!win.isDestroyed()) win.webContents.send('bench:worker-exit', code)
  })
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    backgroundColor: '#111114',
    webPreferences: {
      preload: here('./preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // keep timers and the call running when the window is hidden
    },
  })
  if (process.env.VITE_DEV_SERVER_URL) win.loadURL(process.env.VITE_DEV_SERVER_URL)
  else win.loadFile(here('../dist/index.html'))

  win.webContents.on('did-finish-load', () => startWorker(win))

  // process metrics, every second
  const timer = setInterval(() => {
    if (win.isDestroyed()) return
    const metrics = app.getAppMetrics().map((m) => ({
      type: m.type,
      name: m.name ?? m.serviceName ?? '',
      pid: m.pid,
      cpu: m.cpu.percentCPUUsage, // % of ONE core
      memMB: Math.round(m.memory.workingSetSize / 1024),
    }))
    win.webContents.send('bench:metrics', { t: Date.now(), metrics })
  }, 1000)
  win.on('closed', () => clearInterval(timer))
}

ipcMain.handle('bench:machine', () => ({
  platform: `${os.platform()} ${os.release()}`,
  arch: os.arch(),
  cpu: os.cpus()[0]?.model ?? 'unknown',
  cores: os.cpus().length,
  ramGB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
  electron: process.versions.electron,
  chrome: process.versions.chrome,
}))

ipcMain.handle('bench:save', async (_e, report: unknown) => {
  const dir = join(app.getPath('documents'), 'rtc-ai-bench')
  await mkdir(dir, { recursive: true })
  const file = join(dir, `report-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  await writeFile(file, JSON.stringify(report, null, 2))
  shell.showItemInFolder(file)
  return file
})

app.whenReady().then(createWindow)
app.on('window-all-closed', () => {
  worker?.kill()
  app.quit()
})
