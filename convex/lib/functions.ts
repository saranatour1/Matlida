import { getAuthUserId } from '@convex-dev/auth/server'
import {
  customAction,
  customCtx,
  customMutation,
  customQuery,
} from 'convex-helpers/server/customFunctions'
import { zCustomAction, zCustomMutation } from 'convex-helpers/server/zod4'
import { ConvexError } from 'convex/values'
import { action, mutation, query } from '../_generated/server'
import type { ActionCtx } from '../_generated/server'
import type { Auth } from 'convex/server'

type AuthCtx = Parameters<typeof getAuthUserId>[0]

/** The signed-in user, looked up through their Convex Auth session. */
const withUser = customCtx(
  async (ctx: { auth: Auth; runQuery: ActionCtx['runQuery'] }) => {
    // getAuthUserId types runQuery as a query's, which also takes an options
    // argument. It passes none, so an action's runQuery works the same.
    const runQuery = ctx.runQuery as AuthCtx['runQuery']
    const userId = await getAuthUserId({ auth: ctx.auth, runQuery })
    if (!userId) throw new ConvexError('Sign in first.')
    return { userId }
  },
)

/** Queries and mutations for signed-in users. They add `ctx.userId`, and throw when nobody is signed in. */
export const authedQuery = customQuery(query, withUser)
export const authedMutation = customMutation(mutation, withUser)
export const authedAction = customAction(action, withUser)

/**
 * Signed-in mutations and actions whose args are Zod schemas, for validating
 * user input at the boundary. Failed args throw `ConvexError({ ZodError: issues })`.
 */
export const zAuthedMutation = zCustomMutation(mutation, withUser)
export const zAuthedAction = zCustomAction(action, withUser)
