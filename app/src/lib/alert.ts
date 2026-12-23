/**
 * The "time is up" sound. Browsers only allow sound after the user has clicked or pressed a key
 * on the page, so primeSound() is called on such actions (Start focus, Send).
 */
let audio: AudioContext | null = null

export function primeSound() {
  try {
    audio ??= new AudioContext()
    void audio.resume()
  } catch {
    audio = null
  }
}

/** Three short tones. Silent if the browser never allowed sound. */
export function beep() {
  if (!audio || audio.state !== 'running') return
  for (let i = 0; i < 3; i++) {
    const at = audio.currentTime + i * 0.35
    const osc = audio.createOscillator()
    const gain = audio.createGain()
    osc.frequency.value = 880
    gain.gain.setValueAtTime(0.2, at)
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.25)
    osc.connect(gain).connect(audio.destination)
    osc.start(at)
    osc.stop(at + 0.26)
  }
}
