// Node 后端：WS 收流 -> ffmpeg 解码成 PCM -> Python /transcribe -> 回发 partial/final
import 'dotenv/config'
import express from 'express'
import { WebSocketServer } from 'ws'
import http from 'http'
import bodyParser from 'body-parser'
import { spawn } from 'child_process'

const app = express()
app.use(bodyParser.json({ limit: '4mb' }))

const server = http.createServer(app)
const wss = new WebSocketServer({ server, path: '/ws/stt' })

const PY_STT_URL = process.env.PY_STT_URL || 'http://localhost:8000/transcribe'
const FFMPEG_BIN = process.env.FFMPEG_BIN || 'ffmpeg'
const PORT = process.env.PORT || 8787

const PARTIAL_INTERVAL_MS = parseInt(process.env.PARTIAL_INTERVAL_MS || '0', 10) // 0=关闭
const PARTIAL_WINDOW_SEC = parseFloat(process.env.PARTIAL_WINDOW_SEC || '2')
const SR = 16000
const BYTES_PER_SAMPLE = 2
const WINDOW_BYTES = Math.max(1, Math.floor(PARTIAL_WINDOW_SEC * SR * BYTES_PER_SAMPLE))

wss.on('connection', (ws) => {
  const id = Math.random().toString(36).slice(2)
  const session = {
    id,
    ff: null,
    // 解码出来的连续 PCM 流
    pcmAll: [],          // 所有新增 PCM 片段（Buffer 数组）
    // “自上个端点以来”的 PCM 片段
    pcmSinceEndpoint: [],
    // partial 定时器
    partialTimer: null,
    lastSentPartialTs: 0,
    closed: false
  }

  const ffArgs = [
    '-loglevel', 'error',
    '-i', 'pipe:0',       // 输入：stdin (webm/opus 连续片段)
    '-ac', '1',
    '-ar', String(SR),
    '-f', 's16le',        // 输出：PCM16LE
    'pipe:1'              // 输出到 stdout
  ]
  try {
    session.ff = spawn(FFMPEG_BIN, ffArgs, { stdio: ['pipe', 'pipe', 'pipe'] })
  } catch (e) {
    ws.send(JSON.stringify({ type: 'status', message: 'ffmpeg 启动失败: ' + e.message }))
    ws.close()
    return
  }

  ws.send(JSON.stringify({ type:'status', message:'connected (faster-whisper via py)' }))

  session.ff.stdout.on('data', (pcmChunk) => {
    // 每当 ffmpeg 解码出 PCM，缓存起来
    session.pcmAll.push(pcmChunk)
    session.pcmSinceEndpoint.push(pcmChunk)
  })

  session.ff.stderr.on('data', (err) => {
    // 可按需打印：console.error('[ffmpeg]', err.toString())
  })

  session.ff.on('close', (code) => {
    if (!session.closed) {
      ws.send(JSON.stringify({ type: 'status', message: `ffmpeg 退出: ${code}` }))
    }
  })

  // 启动 partial 定时器（可选）
  if (PARTIAL_INTERVAL_MS > 0) {
    session.partialTimer = setInterval(async () => {
      try {
        if (session.pcmSinceEndpoint.length === 0) return
        const windowBuf = getWindow(session.pcmSinceEndpoint, WINDOW_BYTES)
        if (!windowBuf || windowBuf.length === 0) return
        const text = await callPyTranscribe(windowBuf)
        if (text) ws.send(JSON.stringify({ type: 'partial', text }))
      } catch (e) {
        // 忽略 partial 错误以免刷屏
      }
    }, PARTIAL_INTERVAL_MS)
  }

  ws.on('message', async (data, isBinary) => {
    if (!isBinary) {
      // 控制消息
      const msg = JSON.parse(data.toString())
      if (msg.type === 'endpoint') {
        // 把自上个端点以来的 PCM 合并成一段送 Python
        const pcm = Buffer.concat(session.pcmSinceEndpoint)
        session.pcmSinceEndpoint = []
        if (pcm.length === 0) return
        try {
          const text = await callPyTranscribe(pcm)
          ws.send(JSON.stringify({ type:'final', text: text || '' }))
        } catch (e) {
          ws.send(JSON.stringify({ type:'status', message:'transcribe error: ' + e.message }))
        }
        return
      }
    }
    // 二进制：webm/opus 小片段 -> 写给 ffmpeg stdin
    if (session.ff?.stdin?.writable) {
      session.ff.stdin.write(data)
    }
  })

  ws.on('close', () => cleanup())
  ws.on('error', () => cleanup())

  function cleanup() {
    session.closed = true
    try { session.ff?.stdin?.end() } catch {}
    try { session.ff?.kill('SIGKILL') } catch {}
    if (session.partialTimer) clearInterval(session.partialTimer)
  }
})

// 调 Python /transcribe
async function callPyTranscribe(pcmBuf) {
  const b64 = pcmBuf.toString('base64')
  const resp = await fetch(process.env.PY_STT_URL || 'http://localhost:8000/transcribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pcm16le: b64, sample_rate: SR, channels: 1 })
  })
  if (!resp.ok) throw new Error('py stt http ' + resp.status)
  const json = await resp.json()
  return (json && json.text || '').trim()
}

// 从若干 Buffer 数组尾部取“最近 N 字节”的滑窗
function getWindow(buffers, needBytes) {
  let total = 0
  for (let i=buffers.length-1; i>=0; i--) {
    total += buffers[i].length
    if (total >= needBytes) {
      // 从 buffers[i] 的尾部起拼
      const out = []
      let remain = needBytes
      for (let j=buffers.length-1; j>=i; j--) {
        const buf = buffers[j]
        if (j === i) {
          out.push(buf.slice(buf.length - remain))
        } else {
          out.push(buf)
          remain -= buf.length
        }
      }
      return Buffer.concat(out)
    }
  }
  // 不足 needBytes 时返回全部
  return Buffer.concat(buffers)
}

app.post('/llm/extract', async (req, res) => {
  // 这里保持和你之前前端调用一致；可替换为你的 LLM 实现
  const result = {
    customer: { name: '张三', phone: '138****8888', age: 35, city: '北京' },
    policy: { product: '重疾险A', term_years: 20, coverage_amount: 500000, start_date: '2025-09-01' },
    premium: { annual: 6800, pay_mode: 'annual', discount: 0 },
    notes: ['客户关注重疾保障', '希望保费不超过7000/年'],
    transcript_hash: 'demo'
  }
  res.json(result)
})

app.post('/bi/render', async (req, res) => {
  const d = req.body
  const md = `# 客户保险 BI 报告
生成时间：${new Date().toISOString()}

## 一、客户信息
- 姓名：${d.customer?.name ?? ''}
- 电话：${d.customer?.phone ?? ''}
- 年龄：${d.customer?.age ?? ''}
- 城市：${d.customer?.city ?? ''}

## 二、保单信息
- 产品：${d.policy?.product ?? ''}
- 保障期限（年）：${d.policy?.term_years ?? ''}
- 保额：${d.policy?.coverage_amount ?? ''}
- 生效日期：${d.policy?.start_date ?? ''}

## 三、保费
- 年交保费：${d.premium?.annual ?? ''}
- 交费方式：${d.premium?.pay_mode ?? ''}
- 优惠：${d.premium?.discount ?? ''}

## 四、要点与风险
${(d.notes ?? []).map((n,i)=>`- ${i+1}. ${n}`).join('\n')}

> 数据来自实时语音转写与结构化提取，敏感信息已可能脱敏。
`
  res.set('Content-Type', 'text/markdown; charset=utf-8').send(md)
})

server.listen(PORT, () => console.log('server listening on', PORT))
