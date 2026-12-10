import rateLimiterTest from '@convex-dev/rate-limiter/test'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { budgetMessage, budgetOf, chargeSpent, metered } from '../../lib/budget'
import schema from '../../schema'
import { modules } from '../../test.setup'

vi.mock('../../lib/ai', () => ({}))

const HOUR = 60 * 60 * 1000

beforeEach(() => {
  // A minute into a 5-hour window: 1970 starts on one.
  vi.useFakeTimers({ now: 5 * HOUR * 100_000 + 60_000 })
})
afterEach(() => {
  vi.useRealTimers()
})

const setup = async () => {
  const t = convexTest(schema, modules)
  rateLimiterTest.register(t)
  const userId = await t.run((ctx) => ctx.db.insert('users', {}))
  /** Spends `cost` dollars on a call estimated at `estimate`; the refusal's words when it's refused. */
  const spend = (estimate: number, cost = estimate) =>
    t.run(async (ctx) => {
      try {
        await metered(ctx, { userId, model: 'm', estimate }, () =>
          Promise.resolve({ result: null, cost }),
        )
        return 'ok'
      } catch (error) {
        return budgetMessage(error)
      }
    })
  const left = () =>
    t.run(async (ctx) => {
      const { window, week, credit } = await budgetOf(ctx, userId)
      return { window: window.value, week: week.value, credit: credit.value }
    })
  return { t, userId, spend, left }
}

test('calls come out of the 5-hour and weekly limits, then the one-time credit, then stop', async () => {
  const { spend, left } = await setup()
  expect(await spend(4)).toBe('ok')
  expect(await left()).toEqual({ window: 1, week: 6, credit: 10 })

  // $2 won't fit in the $1 left of the window, so the credit pays.
  expect(await spend(2)).toBe('ok')
  expect(await left()).toEqual({ window: 1, week: 6, credit: 8 })

  // Nothing has $9 left: refused until the week, the later of the two, starts over.
  expect(await spend(9)).toBe(
    "You've used your AI limit ($5 per 5 hours, $10 a week) and your one-time $10 credit. You can carry on in 3 days.",
  )
  expect(await left()).toEqual({ window: 1, week: 6, credit: 8 })
})

test('a call is charged what it cost, even past its estimate', async () => {
  const { spend, left } = await setup()
  expect(await spend(0.01, 4.5)).toBe('ok')
  expect(await left()).toEqual({ window: 0.5, week: 5.5, credit: 10 })
})

test('the 5-hour limit starts over, and the credit never does', async () => {
  const { spend, left } = await setup()
  await spend(4)
  await spend(3)
  vi.advanceTimersByTime(5 * HOUR)
  expect(await spend(3)).toBe('ok')
  const after = await left()
  // `budgetOf` sends the window as last saved: the 3 dollars came out of a fresh one.
  expect(after).toMatchObject({ window: 2, week: 3, credit: 7 })
})

test('a background charge lands even when nothing has room', async () => {
  const { t, userId, left } = await setup()
  await t.run((ctx) => chargeSpent(ctx, userId, 30))
  expect(await left()).toMatchObject({ window: -25, week: -20 })
})
