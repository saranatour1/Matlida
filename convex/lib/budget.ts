import { HOUR, RateLimiter } from '@convex-dev/rate-limiter'
import { wrapLanguageModel } from 'ai'
import { ConvexError } from 'convex/values'
import { components } from '../_generated/api'
import { env } from '../_generated/server'
import { chatModel, languageModel } from './ai'
import { waitInWords } from './time'
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import type { ActionCtx, Id, MutationCtx, QueryCtx } from './ctx'

/**
 * Each person's AI spend, in dollars: per 5 hours, per week, and a one-time
 * credit used only once a window has run out. Each comes from the deployment
 * (`AI_LIMIT_5H_USD`, `AI_LIMIT_WEEK_USD`, `AI_CREDIT_USD`), else 5, 25 and 10.
 */
export const LIMITS_USD = {
  window: Number(env.AI_LIMIT_5H_USD) || 5,
  week: Number(env.AI_LIMIT_WEEK_USD) || 25,
  credit: Number(env.AI_CREDIT_USD) || 10,
}

/** The limits count millionths of a dollar. */
const MICROS = 1_000_000
const DAY = 24 * HOUR

/**
 * Spend per person, keyed by user id. The credit is a window that never
 * starts over. The deployment's own ceiling is the gateway spend limit in
 * the Convex dashboard.
 */
const spend = new RateLimiter(components.rateLimiter, {
  aiWindow: {
    kind: 'fixed window',
    rate: LIMITS_USD.window * MICROS,
    period: 5 * HOUR,
    start: 0,
  },
  /** Weeks start on Monday at midnight UTC: 1970 began on a Thursday. */
  aiWeek: {
    kind: 'fixed window',
    rate: LIMITS_USD.week * MICROS,
    period: 7 * DAY,
    start: 4 * DAY,
  },
  aiCredit: {
    kind: 'fixed window',
    rate: LIMITS_USD.credit * MICROS,
    period: 100 * 365 * DAY,
    start: 0,
  },
})

type RunCtx = MutationCtx | ActionCtx
type Limit = 'aiWindow' | 'aiWeek' | 'aiCredit'

/** What pays for a call: the 5-hour and weekly windows, or the one-time credit. */
type Pool = 'windows' | 'credit'

/**
 * Where a call of about `estimate` dollars is paid from. Throws a
 * `UsageLimit` error, with when there's room again, when nothing can pay.
 */
const poolFor = async (
  ctx: RunCtx,
  userId: Id<'users'>,
  estimate: number,
): Promise<Pool> => {
  const count = Math.max(1, Math.round(estimate * MICROS))
  // The limiter throws on a count past a whole limit, so a call bigger
  // than one only needs that limit untouched.
  const room = (name: Limit, cap: number) =>
    spend.check(ctx, name, { key: userId, count: Math.min(count, cap * MICROS) })
  const [window, week] = await Promise.all([
    room('aiWindow', LIMITS_USD.window),
    room('aiWeek', LIMITS_USD.week),
  ])
  if (window.ok && week.ok) return 'windows'
  const credit = await room('aiCredit', LIMITS_USD.credit)
  if (credit.ok) return 'credit'
  throw new ConvexError({
    kind: 'UsageLimit',
    retryAfter: Math.max(
      window.ok ? 0 : window.retryAfter,
      week.ok ? 0 : week.retryAfter,
    ),
  })
}

/** Takes `cost` dollars from `pool`, even past what's left: the call already ran. */
const charge = async (
  ctx: RunCtx,
  userId: Id<'users'>,
  pool: Pool,
  cost: number,
) => {
  const count = Math.round(cost * MICROS)
  if (count <= 0) return
  const names: Array<Limit> =
    pool === 'credit' ? ['aiCredit'] : ['aiWindow', 'aiWeek']
  await Promise.all(
    names.map((name) =>
      spend.limit(ctx, name, {
        key: userId,
        count,
        reserve: true,
      }),
    ),
  )
}

/** The gateway's own cost for a call, in dollars, from its provider metadata. */
const costOf = (metadata: unknown) => {
  const gateway = (
    metadata as { convexGateway?: { cost?: unknown } } | undefined
  )?.convexGateway
  return typeof gateway?.cost === 'number' ? gateway.cost : 0
}

/**
 * A chat model for `userId`, refused once their limits and credit are used
 * up, and charged each step's cost when it finishes: any id the gateway serves.
 */
export const budgetedModel = (
  ctx: ActionCtx,
  userId: Id<'users'>,
  model: string,
) =>
  wrapLanguageModel({
    model: chatModel(model),
    middleware: {
      specificationVersion: 'v4',
      wrapGenerate: async ({ doGenerate }) => {
        const pool = await poolFor(ctx, userId, 0)
        const result = await doGenerate()
        await charge(ctx, userId, pool, costOf(result.providerMetadata))
        return result
      },
      wrapStream: async ({ doStream }) => {
        const pool = await poolFor(ctx, userId, 0)
        const { stream, ...rest } = await doStream()
        const charged = new TransformStream<
          LanguageModelV4StreamPart,
          LanguageModelV4StreamPart
        >({
          transform: async (part, controller) => {
            if (part.type === 'finish') {
              await charge(ctx, userId, pool, costOf(part.providerMetadata))
            }
            controller.enqueue(part)
          },
        })
        return { ...rest, stream: stream.pipeThrough(charged) }
      },
    },
  })

/**
 * Runs `run`, one gateway call that isn't a chat model (a picture, a
 * transcription, a decision), under `userId`'s limits: refused unless about
 * `estimate` dollars fit, then charged the `cost` it returns.
 */
export const metered = async <T>(
  ctx: RunCtx,
  {
    userId,
    estimate,
  }: { userId: Id<'users'>; model: string; estimate: number },
  run: () => Promise<{ result: T; cost: number }>,
): Promise<T> => {
  const pool = await poolFor(ctx, userId, estimate)
  const { result, cost } = await run()
  await charge(ctx, userId, pool, cost)
  return result
}

/**
 * Charges `cost` dollars for a call that already ran outside `metered`, like
 * a video made in the background: from the windows while they have room,
 * else the credit, else the windows anyway.
 */
export const chargeSpent = async (
  ctx: RunCtx,
  userId: Id<'users'>,
  cost: number,
) => {
  const pool = await poolFor(ctx, userId, cost).catch(() => 'windows' as const)
  await charge(ctx, userId, pool, cost)
}

/**
 * One limit as last saved, in dollars: what was left at the start of window
 * `ts`. The browser adds the windows that have passed since, so this query
 * never reads the clock.
 */
const limitOf = async (
  ctx: QueryCtx,
  userId: Id<'users'>,
  name: Limit,
) => {
  const { value, ts, config } = await spend.getValue(ctx, name, {
    key: userId,
  })
  return {
    value: value / MICROS,
    ts,
    cap: config.rate / MICROS,
    period: config.period,
    /** When the first window started: windows start over every `period` from it. */
    start: (config.kind === 'fixed window' && config.start) || 0,
  }
}

/** `userId`'s 5-hour and weekly limits and one-time credit. */
export const budgetOf = async (ctx: QueryCtx, userId: Id<'users'>) => {
  const [window, week, credit] = await Promise.all([
    limitOf(ctx, userId, 'aiWindow'),
    limitOf(ctx, userId, 'aiWeek'),
    limitOf(ctx, userId, 'aiCredit'),
  ])
  return { window, week, credit }
}

/** The limit's refusal in the user's words, or null when `error` is something else. Looks inside wrapped errors. */
export const budgetMessage = (error: unknown): string | null => {
  if (error instanceof ConvexError) {
    const data = error.data as
      | { kind?: string; retryAfter?: number }
      | undefined
    if (data?.kind === 'UsageLimit') {
      return `You've used your AI limit ($${LIMITS_USD.window} per 5 hours, $${LIMITS_USD.week} a week) and your one-time $${LIMITS_USD.credit} credit. You can carry on in ${waitInWords(data.retryAfter ?? 0)}.`
    }
  }
  if (error && typeof error === 'object') {
    const { cause, errors, lastError } = error as {
      cause?: unknown
      errors?: Array<unknown>
      lastError?: unknown
    }
    for (const inner of [cause, lastError, ...(errors ?? [])]) {
      const message =
        inner !== undefined && inner !== error ? budgetMessage(inner) : null
      if (message) return message
    }
  }
  return null
}

/** The chat model, unmetered, for code paths that already metered the call. */
export { chatModel, languageModel }
