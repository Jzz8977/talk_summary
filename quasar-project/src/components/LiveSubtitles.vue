<template>
  <div class="live-subtitles-wrapper theme-dark">
    <div class="bg-gradient"></div>
    <canvas ref="particlesCanvas" class="particles-canvas"></canvas>

    <div class="hud">
      <canvas ref="ringCanvas" class="ring-canvas"></canvas>

      <div class="subtitle-panel">
        <div class="subtitle locked" v-if="lockedLine">
          {{ lockedLine }}
        </div>

        <div class="subtitle live">
          <span class="prefix">{{ commonPrefix }}</span>
          <span class="fresh" :class="{ karaoke: mode==='karaoke', typing: mode==='typewriter' }" ref="freshEl">
            {{ freshTail }}
          </span>
          <span class="cursor" v-if="mode!=='karaoke'">▌</span>
        </div>
      </div>

      <div class="controls q-gutter-sm">
        <q-btn :label="recording ? '停止' : '开始语音'" color="primary" glossy no-caps @click="toggle"/>
        <q-toggle v-model="vadEnabled" label="前端VAD" color="teal" />
        <q-toggle v-model="showParticles" label="粒子背景" color="orange" />
        <q-toggle v-model="showRing" label="环形EQ" color="purple" />
        <q-btn :label="'清屏'" color="negative" outline no-caps @click="clearAll"/>

        <!-- 模式切换：WS / WebSpeech -->
        <q-btn-dropdown color="grey-8" outline no-caps label="输入源">
          <q-list dense>
            <q-item clickable v-close-popup @click="setInput('webspeech')">
              <q-item-section>浏览器 Web Speech（免后端）</q-item-section>
            </q-item>
            <q-item clickable v-close-popup @click="setInput('ws')">
              <q-item-section>WebSocket（配后端 STT）</q-item-section>
            </q-item>
          </q-list>
        </q-btn-dropdown>

        <q-btn-group spread>
          <q-btn label="Karaoke" :outline="mode!=='karaoke'" :color="mode==='karaoke' ? 'teal' : 'grey-7'" no-caps @click="mode='karaoke'"/>
          <q-btn label="打字机" :outline="mode!=='typewriter'" :color="mode==='typewriter' ? 'indigo' : 'grey-7'" no-caps @click="mode='typewriter'"/>
        </q-btn-group>
      </div>

      <div class="status-strip">
        <div class="dot" :class="{ on: recording }"></div>
        <div class="text">{{ status }} ｜ 源：{{ inputModeLabel }}</div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount, computed } from 'vue'

// 1) 配置：WS 地址（用于“WS 输入源”）
// const WS_URL = import.meta.env.VITE_WS_URL || 'ws://localhost:8787/ws/stt'
const WS_URL = (() => {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  const host = location.host
  return `${proto}://${host}/ws/stt`
})()
// 2) UI state
const status = ref('idle')
const recording = ref(false)
const vadEnabled = ref(true)
const mode = ref('karaoke') // 'karaoke' | 'typewriter'
const showParticles = ref(true)
const showRing = ref(true)

const commonPrefix = ref('')
const freshTail = ref('')
const lockedLine = ref('')

let ws = null
let mediaStream = null
let mediaRecorder = null
let audioCtx = null
let analyser = null
let rafId = 0
let particlesId = 0

// VAD
let silenceMs = 0
let speaking = false

// Canvas refs
const ringCanvas = ref(null)
const particlesCanvas = ref(null)
const freshEl = ref(null)

// 3) 输入源：'webspeech' | 'ws'
const inputMode = ref('webspeech') // 默认给你免后端可用
const inputModeLabel = computedLabel()
function computedLabel() {
  return {
    value: computed(() => inputMode.value === 'webspeech' ? 'Web Speech' : 'WebSocket')
  }
}
function setInput(m) {
  if (recording.value) stop()
  inputMode.value = m
  status.value = `切换到 ${m === 'webspeech' ? 'Web Speech' : 'WebSocket'} 模式`
}

// Web Speech
let recog = null
const hasWebSpeech = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition)

// —— 主控制 —— //
function toggle() {
  if (recording.value) stop()
  else start()
}

async function start() {
  if (inputMode.value === 'webspeech') {
    startWebSpeech()
  } else {
    await startWS()
  }
}

function stop() {
  if (inputMode.value === 'webspeech') {
    stopWebSpeech()
  } else {
    stopWS()
  }
  teardownAudio()
  recording.value = false
  status.value = 'stopped'
}

// —— Web Speech 模式 —— //
function startWebSpeech() {
  if (!hasWebSpeech) { status.value = '该浏览器不支持 Web Speech'; return }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition
  recog = new SR()
  recog.continuous = true
  recog.interimResults = true
  recog.lang = 'zh-CN'
  recog.onstart = () => { status.value = 'Web Speech 识别中'; recording.value = true; startVisuals() }
  recog.onerror = e => { status.value = 'Web Speech 错误：' + e.error; recording.value = false; }
  recog.onend = () => { status.value = 'Web Speech 结束'; recording.value = false; }
  recog.onresult = (ev) => {
    let interim = ''
    let final = ''
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const res = ev.results[i]
      if (res.isFinal) final += res[0].transcript
      else interim += res[0].transcript
    }
    if (interim) applyPartial(interim)
    if (final) finalizeLine(final)
  }
  recog.start()
}

function stopWebSpeech() {
  try { recog && recog.stop() } catch {}
  recog = null
}

// —— WS 模式 —— //
async function startWS() {
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true })
    ws = new WebSocket(WS_URL)
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => {
      status.value = 'WS 连接成功，录音中...'
      recording.value = true
      setupAudioAnalyser()
      startRecorder()
      startVisuals()
    }
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.type === 'partial') {
        applyPartial(msg.text || '')
      } else if (msg.type === 'final') {
        finalizeLine(msg.text || '')
      } else if (msg.type === 'status') {
        status.value = msg.message
      }
    }
    ws.onclose = () => { status.value = 'WS 关闭'; recording.value = false }
    ws.onerror = () => { status.value = 'WS 错误'; recording.value = false }
  } catch (e) {
    status.value = '麦克风权限或连接错误：' + e.message
  }
}

function stopWS() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop()
  mediaStream && mediaStream.getTracks().forEach(t => t.stop())
  ws && ws.close()
}

// —— 录音 + 前端 VAD —— //
function setupAudioAnalyser() {
  audioCtx = new (window.AudioContext || window.webkitAudioContext)()
  const src = audioCtx.createMediaStreamSource(mediaStream)
  analyser = audioCtx.createAnalyser()
  analyser.fftSize = 1024
  analyser.smoothingTimeConstant = 0.85
  src.connect(analyser)
}
function teardownAudio() {
  cancelAnimationFrame(rafId)
  cancelAnimationFrame(particlesId)
  try { audioCtx && audioCtx.close() } catch {}
  analyser = null
  audioCtx = null
}

function startRecorder() {
  mediaRecorder = new MediaRecorder(mediaStream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 24000 })
  mediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0 && ws && ws.readyState === 1) {
      e.data.arrayBuffer().then(buf => ws.send(buf))
    }
  }
  mediaRecorder.start(300)

  if (vadEnabled.value) {
    const vadLoop = () => {
      if (!recording.value || !analyser) return
      const data = new Uint8Array(analyser.fftSize/2)
      analyser.getByteFrequencyData(data)
      let rms = 0
      for (let i=0;i<data.length;i++) { const v = data[i]/255; rms += v*v }
      rms = Math.sqrt(rms/data.length)
      if (rms > 0.08) { speaking = true; silenceMs = 0 }
      else {
        if (speaking) silenceMs += 100
        if (silenceMs > 800) {
          speaking = false
          ws && ws.readyState===1 && ws.send(JSON.stringify({ type:'endpoint' }))
          silenceMs = 0
        }
      }
      setTimeout(vadLoop, 100)
    }
    vadLoop()
  }
}

// —— 字幕差分动画 —— //
function lcp(a, b) {
  const L = Math.min(a.length, b.length)
  let i = 0
  while (i < L && a[i] === b[i]) i++
  return a.slice(0, i)
}
let lastPartial = ''
function applyPartial(text) {
  const prefix = lcp(lastPartial, text)
  const tail = text.slice(prefix.length)
  commonPrefix.value = prefix
  freshTail.value = tail
  lastPartial = text
  pulseFresh()
}
function finalizeLine(text) {
  lockedLine.value = text
  commonPrefix.value = ''
  freshTail.value = ''
  lastPartial = ''
  burstParticles()
}
function clearAll() {
  lockedLine.value = ''
  commonPrefix.value = ''
  freshTail.value = ''
  lastPartial = ''
}
function pulseFresh() {
  const el = freshEl.value
  if (!el) return
  el.classList.remove('pulse')
  void el.offsetWidth
  el.classList.add('pulse')
}

// —— 可视化（环形EQ + 粒子） —— //
function startVisuals() { startRing(); startParticles() }

function startRing() {
  const canvas = ringCanvas.value; if (!canvas) return
  const ctx = canvas.getContext('2d')
  const DPR = window.devicePixelRatio || 1
  let w, h, r
  const resize = () => {
    w = canvas.clientWidth; h = canvas.clientHeight
    canvas.width = w * DPR; canvas.height = h * DPR
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0)
    r = Math.min(w, h)/2 - 6
  }
  resize(); const ro = new ResizeObserver(resize); ro.observe(canvas)

  const loop = () => {
    rafId = requestAnimationFrame(loop)
    ctx.clearRect(0,0,canvas.width,canvas.height)
    if (!showRing.value || !analyser) return
    const N = 64; const data = new Uint8Array(N); analyser.getByteFrequencyData(data)
    ctx.save(); ctx.translate(w/2, h/2)
    for (let i=0;i<N;i++) {
      const p = data[i]/255; const bar = 8 + p*24
      const angle = (i/N) * Math.PI*2
      const x = Math.cos(angle) * r; const y = Math.sin(angle) * r
      ctx.save(); ctx.translate(x,y); ctx.rotate(angle)
      ctx.fillStyle = `rgba(255,255,255,${0.35 + p*0.65})`
      ctx.fillRect(0, -1.5, bar, 3)
      ctx.restore()
    }
    ctx.restore()
  }
  loop()
}

function startParticles() {
  const canvas = particlesCanvas.value; if (!canvas) return
  const ctx = canvas.getContext('2d')
  const DPR = window.devicePixelRatio || 1
  let w, h
  const resize = () => {
    w = canvas.clientWidth; h = canvas.clientHeight
    canvas.width = w * DPR; canvas.height = h * DPR
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0)
  }
  resize(); const ro = new ResizeObserver(resize); ro.observe(canvas)

  const count = 80
  const parts = Array.from({length: count}).map(()=> ({
    x: Math.random()*w, y: Math.random()*h,
    vx: (Math.random()-0.5)*0.4, vy: (Math.random()-0.5)*0.4, r: 1 + Math.random()*2
  }))

  const loop = () => {
    particlesId = requestAnimationFrame(loop)
    ctx.clearRect(0,0,w,h)
    if (!showParticles.value) return
    ctx.globalAlpha = 0.8
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy
      if (p.x < 0 || p.x > w) p.vx *= -1
      if (p.y < 0 || p.y > h) p.vy *= -1
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI*2); ctx.fillStyle = 'white'; ctx.fill()
    }
    ctx.globalAlpha = 0.15
    for (let i=0;i<count;i++) for (let j=i+1;j<count;j++) {
      const a = parts[i], b = parts[j]
      const dx = a.x-b.x, dy = a.y-b.y, d2 = dx*dx + dy*dy
      if (d2 < 140*140) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.strokeStyle = 'white'; ctx.lineWidth = 0.5; ctx.stroke() }
    }
  }
  loop()
}
function burstParticles() {
  const canvas = particlesCanvas.value; if (!canvas) return
  canvas.classList.remove('flash'); void canvas.offsetWidth; canvas.classList.add('flash')
}

onBeforeUnmount(() => { stop() })
</script>

<style scoped>
.live-subtitles-wrapper { position: relative; width: 100%; height: 100vh; overflow: hidden; --glow: .9; }
.theme-dark .bg-gradient {
  position:absolute; inset:0;
  background: radial-gradient(1200px 600px at 20% 10%, rgba(0,255,200,0.18), transparent 60%),
              radial-gradient(800px 500px at 80% 80%, rgba(155,100,255,0.18), transparent 60%),
              linear-gradient(120deg, #0e0f13, #0a0b10);
  filter: saturate(1.05);
}
.particles-canvas { position:absolute; inset:0; z-index: 1; mix-blend-mode: screen; transition: filter .3s ease; }
.particles-canvas.flash { filter: brightness(2.1); }
.hud { position:absolute; inset:0; z-index: 2; display:flex; flex-direction: column; align-items:center; justify-content:center; gap:18px; padding:24px; }
.ring-canvas { width: 320px; height: 320px; opacity:.9; filter: drop-shadow(0 0 6px rgba(0,255,255,.6)); }
.subtitle-panel {
  max-width: min(1200px,90vw); min-height: 120px; border-radius: 16px; padding: 16px 22px;
  backdrop-filter: blur(10px); background: rgba(255,255,255,0.06);
  box-shadow: 0 10px 40px rgba(0,0,0,0.35), inset 0 0 1px rgba(255,255,255,0.3);
}
.subtitle { font-size: clamp(22px, 4vw, 44px); line-height: 1.35; color: #eaf7ff;
  text-shadow: 0 0 2px rgba(0,255,255,0.9), 0 0 10px rgba(0,255,200,0.35); white-space: pre-wrap; }
.subtitle.locked { opacity:.6; filter: blur(.1px); margin-bottom: 8px; }
.subtitle.live .prefix { opacity:.75; }
.subtitle .fresh { display:inline-block; padding-inline: 2px; }
.subtitle .fresh.karaoke {
  background: linear-gradient(90deg, rgba(0,255,200,0.0), rgba(0,255,200,0.25)),
              linear-gradient(90deg, rgba(255,255,255,0.0), rgba(255,255,255,0.9));
  background-size: 200% 100%, 0% 100%; background-repeat: no-repeat; animation: karaokeFill 1.2s linear infinite;
}
@keyframes karaokeFill { 0% { background-position: 200% 0, 0 0 } 100% { background-position: -200% 0, 100% 0 } }
.subtitle .fresh.typing { border-right: 2px solid rgba(255,255,255,0.8); }
.cursor { margin-left: 2px; opacity:.8; animation: blink 1s steps(2,start) infinite; }
@keyframes blink { 50% { opacity: .2 } }
.pulse { animation: pulse 320ms ease-out; }
@keyframes pulse { 0%{ transform: scale(1) } 60%{ transform: scale(1.02); text-shadow: 0 0 20px rgba(0,255,255,0.65) } 100%{ transform: scale(1) } }
.controls, .sliders { margin-top:8px; display:flex; gap:12px; align-items:center; justify-content:center; flex-wrap: wrap; color:#cfe; }
.status-strip { margin-top:4px; display:flex; align-items:center; gap:8px; color:#bfe; opacity:.7; }
.status-strip .dot { width:10px; height:10px; border-radius:50%; background:#666; box-shadow: 0 0 8px rgba(0,255,180,0.0); transition: all .25s }
.status-strip .dot.on { background:#00ffc3; box-shadow: 0 0 12px rgba(0,255,180,0.9) }
@media (max-width: 640px) { .ring-canvas { width: 220px; height: 220px } .subtitle-panel { min-height: 96px } }
</style>
