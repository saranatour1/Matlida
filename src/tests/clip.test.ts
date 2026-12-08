import { describe, expect, test } from 'vitest'
import {
  addChunk,
  clipWav,
  downsample,
  dropBefore,
  startClip,
} from '../lib/clip'

const RATE = 48_000
/** A 1024-sample chunk where every sample is `value`. */
const chunk = (value: number) => new Float32Array(1024).fill(value)

/** The WAV's sample rate and its samples, back as numbers from -1 to 1. */
const read = async (wav: Blob) => {
  const bytes = new DataView(await wav.arrayBuffer())
  const samples = []
  for (let at = 44; at < bytes.byteLength; at += 2) {
    samples.push(bytes.getInt16(at, true) / 0x8000)
  }
  return { rate: bytes.getUint32(24, true), samples }
}

describe('clip', () => {
  test('counts time by samples', () => {
    const clip = startClip(RATE)
    expect(addChunk(clip, chunk(0))).toBeCloseTo((1024 / RATE) * 1000)
    expect(addChunk(clip, chunk(0))).toBeCloseTo((2048 / RATE) * 1000)
  })

  test('keeps only recent chunks, but always the latest', () => {
    const clip = startClip(RATE)
    for (let i = 0; i < 100; i++) addChunk(clip, chunk(i / 100))
    dropBefore(clip, (100 * 1024 * 1000) / RATE - 100)
    expect(clip.chunks.length).toBeLessThanOrEqual(6)
    expect(clip.end - clip.start).toBe(clip.chunks.length * 1024)
    dropBefore(clip, Infinity)
    expect(clip.chunks).toHaveLength(1)
  })

  test('sends only the asked span, at 16 kHz', async () => {
    const clip = startClip(RATE)
    // A second of quiet, half a second of talking, a second of quiet.
    let ms = 0
    while (ms < 2500) {
      ms = addChunk(clip, chunk(ms >= 1000 && ms < 1500 ? 0.5 : 0))
    }
    const { rate, samples } = await read(clipWav(clip, 900, 1600))
    expect(rate).toBe(16_000)
    expect(samples.length).toBeGreaterThan(16_000 * 0.69)
    expect(samples.length).toBeLessThan(16_000 * 0.71)
    expect(Math.max(...samples)).toBeCloseTo(0.5, 2)
    expect(samples[0]).toBe(0)
  })

  test('a span past what was kept is cut to it', async () => {
    const clip = startClip(RATE)
    for (let i = 0; i < 10; i++) addChunk(clip, chunk(0.25))
    const { samples } = await read(clipWav(clip, -500, 10_000))
    expect(samples.length).toBe(Math.floor((10 * 1024) / 3))
  })

  test('downsampling averages, and leaves 16 kHz alone', () => {
    const out = downsample(new Float32Array([0, 0.3, 0.6, 1, 1, 1]), RATE)
    expect(out).toHaveLength(2)
    expect(out[0]).toBeCloseTo(0.3)
    expect(out[1]).toBe(1)
    const same = new Float32Array([0.1, 0.2])
    expect(downsample(same, 16_000)).toBe(same)
  })
})
