import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { hedged } from '../../lib/hedged'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

/** A start that answers each try after its own delay, or fails with its own error. */
const tries = (...plans: Array<{ ms: number; fail?: string }>) => {
  let n = 0
  const start = vi.fn(() => {
    const plan = plans[n]
    const index = n++
    return new Promise<string>((resolve, reject) =>
      setTimeout(
        () =>
          plan.fail ? reject(new Error(plan.fail)) : resolve(`try ${index}`),
        plan.ms,
      ),
    )
  })
  return start
}

test('an answer in time is the only try', async () => {
  const start = tries({ ms: 300 })
  const result = hedged(start, 1000)
  await vi.advanceTimersByTimeAsync(2000)
  await expect(result).resolves.toBe('try 0')
  expect(start).toHaveBeenCalledTimes(1)
})

test('a slow first try gets a second, and the first to answer wins', async () => {
  const start = tries({ ms: 5000 }, { ms: 300 })
  const result = hedged(start, 1000)
  await vi.advanceTimersByTimeAsync(1300)
  await expect(result).resolves.toBe('try 1')
  expect(start).toHaveBeenCalledTimes(2)
})

test('a failure before the wait is up throws it, without a second try', async () => {
  const start = tries({ ms: 100, fail: 'too big' })
  const result = hedged(start, 1000)
  const settled = expect(result).rejects.toThrow('too big')
  await vi.advanceTimersByTimeAsync(2000)
  await settled
  expect(start).toHaveBeenCalledTimes(1)
})

test('when both tries fail, the first one’s error is thrown', async () => {
  const start = tries({ ms: 3000, fail: 'first' }, { ms: 100, fail: 'second' })
  const result = hedged(start, 1000)
  const settled = expect(result).rejects.toThrow('first')
  await vi.advanceTimersByTimeAsync(5000)
  await settled
})

test('a second try that fails still waits for the first', async () => {
  const start = tries({ ms: 3000 }, { ms: 100, fail: 'second' })
  const result = hedged(start, 1000)
  await vi.advanceTimersByTimeAsync(5000)
  await expect(result).resolves.toBe('try 0')
})
