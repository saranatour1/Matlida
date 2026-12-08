import { encodeWav } from '~/lib/wav'

/** Speech-to-text gets 16 kHz mono: plenty for speech, and a third of a 48 kHz mic. */
const RATE = 16_000
/** Kept before your first word and after your last, so neither is clipped. */
export const LEAD_MS = 300
export const TAIL_MS = 400
/**
 * Kept while nobody talks: the lead-in, plus the quarter second that talking
 * over a reply takes to count, since your turn starts back where you did.
 */
export const WAITING_MS = 1000

/** The mic's samples since the call started listening, timed by counting them. */
export type Clip = {
  rate: number
  chunks: Array<Float32Array>
  /** The first kept sample, counted from when listening started. */
  start: number
  /** Just past the last sample. */
  end: number
}

export const startClip = (rate: number): Clip => ({
  rate,
  chunks: [],
  start: 0,
  end: 0,
})

const msOf = (clip: Clip, samples: number) => (samples / clip.rate) * 1000
const toSamples = (clip: Clip, ms: number) =>
  Math.round((ms / 1000) * clip.rate)

/** Adds a chunk. Returns how long the call has been listening, in ms, by the audio's own clock. */
export const addChunk = (clip: Clip, samples: Float32Array) => {
  clip.chunks.push(samples)
  clip.end += samples.length
  return msOf(clip, clip.end)
}

/** Drops whole chunks that end before `ms`, always keeping the latest. */
export const dropBefore = (clip: Clip, ms: number) => {
  const keep = toSamples(clip, ms)
  while (clip.chunks.length > 1 && clip.start + clip.chunks[0].length <= keep) {
    clip.start += clip.chunks[0].length
    clip.chunks.shift()
  }
}

/** Averages each run of samples into one at 16 kHz. Speech has little above 8 kHz, so that's filter enough. */
export const downsample = (samples: Float32Array, rate: number) => {
  if (rate <= RATE) return samples
  const ratio = rate / RATE
  const out = new Float32Array(Math.floor(samples.length / ratio))
  for (let i = 0; i < out.length; i++) {
    const from = Math.floor(i * ratio)
    const to = Math.min(samples.length, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = from; j < to; j++) sum += samples[j]
    out[i] = sum / (to - from)
  }
  return out
}

/** The audio from `fromMs` to `toMs`, within what's kept, as a 16 kHz WAV. */
export const clipWav = (clip: Clip, fromMs: number, toMs: number) => {
  const from = Math.max(clip.start, toSamples(clip, fromMs))
  const to = Math.min(clip.end, toSamples(clip, toMs))
  const samples = new Float32Array(Math.max(0, to - from))
  let at = clip.start
  for (const chunk of clip.chunks) {
    const lo = Math.max(from, at)
    const hi = Math.min(to, at + chunk.length)
    if (hi > lo) samples.set(chunk.subarray(lo - at, hi - at), lo - from)
    at += chunk.length
  }
  return new Blob(
    [encodeWav(downsample(samples, clip.rate), Math.min(clip.rate, RATE))],
    { type: 'audio/wav' },
  )
}
