/**
 * Broadcast Stage Draft Clock helper + optional subtle Web Audio beep warning (< 5s).
 */
export function playClockBeep(freq = 880, durationMs = 110) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.value = 0.06;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => { osc.stop(); ctx.close(); }, durationMs);
  } catch {
    // AudioContext blocked until user gesture — ignore cleanly
  }
}
