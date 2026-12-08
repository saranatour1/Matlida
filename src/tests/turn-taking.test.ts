import { describe, expect, test } from 'vitest'
import { hear, startListening } from '../lib/turn-taking'
import type { TurnEvent } from '../lib/turn-taking'

const LOUD = 0.2
const QUIET = 0.001
/** Between the normal bar and the bar while the assistant talks: its own voice leaking in. */
const ECHO = 0.04

type Segment = { ms: number; level: number }

/**
 * Feeds 50 ms microphone samples through `hear`, the way the call loop does,
 * and returns each non-"none" event with the time it fired. `replying` flips
 * to false on "pause", true on "resume", like the audio does.
 */
const run = (
  segments: Array<Segment>,
  { replying = false, echo = 0, thinking = false } = {},
) => {
  let state = startListening(0)
  let playing = replying
  let paused = false
  let now = 0
  const events: Array<[TurnEvent, number]> = []
  for (const { ms, level } of segments) {
    for (const end = now + ms; now < end; now += 50) {
      const { next, event } = hear(state, {
        level,
        now,
        replying: playing,
        paused,
        echo: playing ? echo : 0,
      })
      state = next
      if (event === 'none') continue
      events.push([event, now])
      if (event === 'pause') [playing, paused] = [false, true]
      // While it's thinking, talking holds the reply until you're done.
      if (event === 'hearing' && thinking) paused = true
      if (event === 'resume' || event === 'send' || event === 'restart') {
        return events
      }
    }
  }
  return events
}

describe('your turn', () => {
  test('ends after a long quiet, not at a mid-sentence pause', () => {
    const events = run([
      { ms: 500, level: QUIET },
      { ms: 1000, level: LOUD },
      { ms: 600, level: QUIET },
      { ms: 800, level: LOUD },
      { ms: 2000, level: QUIET },
    ])
    expect(events.map(([e]) => e)).toEqual(['hearing', 'send'])
    const [, sentAt] = events[1] ?? []
    expect(sentAt).toBeGreaterThan(2900 + 800 - 100)
    expect(sentAt).toBeLessThan(2900 + 800 + 150)
  })

  test('is cut at the 30 s limit if you never stop', () => {
    expect(run([{ ms: 31_000, level: LOUD }]).map(([e]) => e)).toEqual([
      'hearing',
      'send',
    ])
  })

  test('restarts the recording after 15 s of nothing', () => {
    expect(run([{ ms: 16_000, level: QUIET }])).toEqual([['restart', 15_050]])
  })
})

describe('talking while it thinks', () => {
  test('is heard at the usual bar, at once', () => {
    expect(
      run([{ ms: 1000, level: ECHO }], { thinking: true }).map(([e]) => e),
    ).toEqual(['hearing'])
  })

  test('an "mm-hm" lets the reply come', () => {
    const events = run(
      [
        { ms: 400, level: LOUD },
        { ms: 2000, level: QUIET },
      ],
      { thinking: true },
    )
    expect(events.map(([e]) => e)).toEqual(['hearing', 'resume'])
  })

  test('saying more makes it your turn', () => {
    const events = run(
      [
        { ms: 1500, level: LOUD },
        { ms: 2000, level: QUIET },
      ],
      { thinking: true },
    )
    expect(events.map(([e]) => e)).toEqual(['hearing', 'send'])
  })
})

describe('talking over the assistant', () => {
  test('a cough does not pause it', () => {
    expect(
      run(
        [
          { ms: 100, level: LOUD },
          { ms: 3000, level: QUIET },
        ],
        { replying: true },
      ),
    ).toEqual([])
  })

  test('its own voice leaking into the mic does not pause it', () => {
    expect(run([{ ms: 3000, level: ECHO }], { replying: true })).toEqual([])
  })

  test('its voice through speakers, louder than the usual bar, does not pause it either', () => {
    // Playing at 0.3, it reaches the mic at 0.12: under half of what it plays.
    expect(
      run([{ ms: 3000, level: 0.12 }], { replying: true, echo: 0.3 }),
    ).toEqual([])
    // You, louder than half of it, still get through.
    expect(
      run([{ ms: 1000, level: 0.2 }], { replying: true, echo: 0.3 }),
    ).toEqual([['pause', 250]])
  })

  test('a quarter second of talking pauses it', () => {
    const events = run([{ ms: 1000, level: LOUD }], { replying: true })
    expect(events).toEqual([['pause', 250]])
  })

  test('an "mm-hm" pauses it briefly, then it carries on', () => {
    const events = run(
      [
        { ms: 400, level: LOUD },
        { ms: 2000, level: QUIET },
      ],
      { replying: true },
    )
    expect(events.map(([e]) => e)).toEqual(['pause', 'resume'])
    const [, resumedAt] = events[1] ?? []
    expect(resumedAt).toBeLessThan(400 + 600 + 200)
  })

  test('really interrupting sends your turn instead of resuming', () => {
    const events = run(
      [
        { ms: 2000, level: LOUD },
        { ms: 2000, level: QUIET },
      ],
      { replying: true },
    )
    expect(events.map(([e]) => e)).toEqual(['pause', 'send'])
  })

  test('never restarts while it is talking', () => {
    expect(run([{ ms: 20_000, level: QUIET }], { replying: true })).toEqual([])
  })
})
