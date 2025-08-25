import os
import base64
import numpy as np
from fastapi import FastAPI
from pydantic import BaseModel
from faster_whisper import WhisperModel

# 环境变量
MODEL_NAME = os.getenv("FASTER_WHISPER_MODEL", "small")  # tiny/base/small/medium/large-v3 等
COMPUTE_TYPE = os.getenv("COMPUTE_TYPE", "int8")         # cpu 建议 int8 / int8_float32；GPU 用 float16
LANGUAGE = os.getenv("LANGUAGE", "zh")                   # 你的主要语种
BEAM_SIZE = int(os.getenv("BEAM_SIZE", "1"))             # 低延迟可设 1
VAD = os.getenv("VAD_FILTER", "true").lower() == "true"  # 启用内置 silero VAD 过滤

print(f"[faster-whisper] loading model={MODEL_NAME} compute_type={COMPUTE_TYPE}")
model = WhisperModel(MODEL_NAME, device="cpu", compute_type=COMPUTE_TYPE)

app = FastAPI(title="faster-whisper STT microservice")

class TranscribeReq(BaseModel):
    # base64 编码的 PCM16LE 16kHz mono
    pcm16le: str
    sample_rate: int = 16000
    channels: int = 1

class TranscribeResp(BaseModel):
    text: str

@app.get("/health")
def health():
    return {"ok": True}

@app.post("/transcribe", response_model=TranscribeResp)
def transcribe(req: TranscribeReq):
    # 解码 PCM16LE -> float32 [-1,1]
    raw = base64.b64decode(req.pcm16le)
    audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0

    # faster-whisper 直接吃 numpy 音频（16k）
    segments, info = model.transcribe(
        audio,
        language=LANGUAGE,
        beam_size=BEAM_SIZE,
        temperature=0.0,
        vad_filter=VAD,
        vad_parameters=dict(min_silence_duration_ms=300),
        without_timestamps=True
    )
    text = "".join(seg.text for seg in segments).strip()
    return {"text": text}
