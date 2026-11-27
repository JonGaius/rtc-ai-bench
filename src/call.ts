/**
 * A loopback WebRTC call: two peer connections in the same page.
 * The video is a synthetic, always-moving canvas (reproducible from one machine to another),
 * or the camera if asked. Audio is a tone.
 */

export type CallOptions = { width: number; height: number; fps: number; camera?: boolean }

export type CallSample = {
  sentFps: number
  recvFps: number
  height: number
  /** frames dropped by the receiver since the last sample */
  dropped: number
  freezes: number
  /** why the encoder lowered quality: "none" | "cpu" | "bandwidth" | "other" */
  qualityLimitation: string
  /** average encode time per frame, ms, since the last sample */
  encodeMs: number
  jitterMs: number
  /** audio samples concealed (lost/late) since the last sample */
  concealed: number
}

export type Call = {
  local: MediaStream
  remote: MediaStream
  sample(): Promise<CallSample>
  stop(): void
}

function canvasSource({ width, height, fps }: CallOptions): { stream: MediaStream; stop: () => void } {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  const g = c.getContext('2d')!
  // a timer at the target fps, not requestAnimationFrame: rAF pauses when the window is hidden
  const draw = (t: number) => {
    // a moving gradient + noisy blocks: enough detail to keep the encoder honest
    const grad = g.createLinearGradient(0, 0, width, height)
    grad.addColorStop(0, `hsl(${(t / 20) % 360} 70% 40%)`)
    grad.addColorStop(1, `hsl(${(t / 20 + 180) % 360} 70% 30%)`)
    g.fillStyle = grad
    g.fillRect(0, 0, width, height)
    for (let i = 0; i < 40; i++) {
      g.fillStyle = `hsla(${(i * 37 + t / 10) % 360} 80% 60% / 0.6)`
      const x = (Math.sin(t / 700 + i) * 0.5 + 0.5) * width
      const y = (Math.cos(t / 900 + i * 1.7) * 0.5 + 0.5) * height
      g.fillRect(x, y, width / 16, height / 9)
    }
    g.fillStyle = '#fff'
    g.font = `${Math.round(height / 9)}px monospace`
    g.fillText(new Date().toISOString().slice(11, 23), width * 0.08, height * 0.55)
  }
  const timer = setInterval(() => draw(performance.now()), 1000 / fps)
  return { stream: c.captureStream(fps), stop: () => clearInterval(timer) }
}

function toneSource(): { stream: MediaStream; stop: () => void } {
  const ctx = new AudioContext()
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  gain.gain.value = 0.05
  const dest = ctx.createMediaStreamDestination()
  osc.connect(gain).connect(dest)
  osc.start()
  return { stream: dest.stream, stop: () => void ctx.close() }
}

export async function startCall(opts: CallOptions): Promise<Call> {
  const stops: (() => void)[] = []
  let video: MediaStream
  if (opts.camera) {
    video = await navigator.mediaDevices.getUserMedia({ video: { width: opts.width, height: opts.height, frameRate: opts.fps } })
    stops.push(() => video.getTracks().forEach((t) => t.stop()))
  } else {
    const v = canvasSource(opts)
    video = v.stream
    stops.push(v.stop)
  }
  const audio = toneSource()
  stops.push(audio.stop)
  const local = new MediaStream([...video.getVideoTracks(), ...audio.stream.getAudioTracks()])

  const a = new RTCPeerConnection()
  const b = new RTCPeerConnection()
  a.onicecandidate = (e) => e.candidate && b.addIceCandidate(e.candidate)
  b.onicecandidate = (e) => e.candidate && a.addIceCandidate(e.candidate)
  const remote = new MediaStream()
  b.ontrack = (e) => remote.addTrack(e.track)
  local.getTracks().forEach((t) => a.addTrack(t, local))

  await a.setLocalDescription()
  await b.setRemoteDescription(a.localDescription!)
  await b.setLocalDescription()
  await a.setRemoteDescription(b.localDescription!)

  // previous counters, to report deltas
  let prev = { dropped: 0, concealed: 0, encodeTime: 0, framesEncoded: 0 }

  const sample = async (): Promise<CallSample> => {
    const out: CallSample = { sentFps: 0, recvFps: 0, height: 0, dropped: 0, freezes: 0, qualityLimitation: 'none', encodeMs: 0, jitterMs: 0, concealed: 0 }
    const [sa, sb] = await Promise.all([a.getStats(), b.getStats()])
    let encodeTime = prev.encodeTime
    let framesEncoded = prev.framesEncoded
    sa.forEach((r) => {
      if (r.type === 'outbound-rtp' && r.kind === 'video') {
        out.sentFps = r.framesPerSecond ?? 0
        out.qualityLimitation = r.qualityLimitationReason ?? 'none'
        encodeTime = r.totalEncodeTime ?? 0
        framesEncoded = r.framesEncoded ?? 0
      }
    })
    let dropped = prev.dropped
    let concealed = prev.concealed
    sb.forEach((r) => {
      if (r.type === 'inbound-rtp' && r.kind === 'video') {
        out.recvFps = r.framesPerSecond ?? 0
        out.height = r.frameHeight ?? 0
        out.freezes = r.freezeCount ?? 0
        dropped = r.framesDropped ?? 0
      }
      if (r.type === 'inbound-rtp' && r.kind === 'audio') {
        out.jitterMs = Math.round((r.jitter ?? 0) * 1000)
        concealed = r.concealedSamples ?? 0
      }
    })
    out.dropped = dropped - prev.dropped
    out.concealed = concealed - prev.concealed
    const frames = framesEncoded - prev.framesEncoded
    out.encodeMs = frames > 0 ? ((encodeTime - prev.encodeTime) / frames) * 1000 : 0
    prev = { dropped, concealed, encodeTime, framesEncoded }
    return out
  }

  return {
    local,
    remote,
    sample,
    stop() {
      a.close()
      b.close()
      stops.forEach((s) => s())
    },
  }
}
