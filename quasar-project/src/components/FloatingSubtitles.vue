<template>
    <div class="floating-wrap" :style="{ transform: `translate(${pos.x}px, ${pos.y}px)` }" @pointerdown="onPointerDown">
        <div class="head">
            <div class="title">字幕小窗</div>
            <div class="spacer"></div>
            <q-btn dense round flat icon="close" @click="$emit('close')" />
        </div>
        <div class="body">
            <div class="scale">
                <LiveSubtitlesMini />
            </div>
        </div>
    </div>
</template>

<script setup>
import { ref } from 'vue'
import LiveSubtitlesMini from './LiveSubtitles.vue'

const pos = ref({ x: 0, y: 0 })
let dragging = false
let sx = 0, sy = 0, ox = 0, oy = 0

function onPointerDown(e) {
    const target = e.target
    if (!target.closest('.head')) return
    dragging = true
    sx = e.clientX; sy = e.clientY
    ox = pos.value.x; oy = pos.value.y
    const up = () => { dragging = false; window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    const move = (ev) => {
        if (!dragging) return
        pos.value.x = ox + (ev.clientX - sx)
        pos.value.y = oy + (ev.clientY - sy)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
}
</script>

<style scoped>
.floating-wrap {
    position: fixed;
    right: 16px;
    bottom: 84px;
    width: 420px;
    height: 260px;
    border-radius: 16px;
    overflow: hidden;
    background: rgba(10, 12, 16, 0.85);
    backdrop-filter: blur(10px);
    box-shadow: 0 10px 40px rgba(0, 0, 0, 0.45), inset 0 0 1px rgba(255, 255, 255, 0.15);
    z-index: 100;
    user-select: none;
}

.head {
    height: 36px;
    display: flex;
    align-items: center;
    padding: 0 8px;
    gap: 8px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    color: #cfe;
}

.title {
    font-size: 12px;
    opacity: .8
}

.spacer {
    flex: 1
}

.body {
    width: 100%;
    height: calc(100% - 36px);
    position: relative;
}

.scale {
    position: absolute;
    inset: 0;
    transform: scale(0.65);
    transform-origin: top left;
    width: 154%;
    height: 154%;
}

@media (max-width: 520px) {
    .floating-wrap {
        width: 92vw;
        height: 48vh;
        right: 4vw;
        bottom: 14vh;
    }

    .scale {
        transform: scale(0.58);
    }
}
</style>
