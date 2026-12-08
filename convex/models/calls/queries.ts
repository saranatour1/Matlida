import { ConvexError } from 'convex/values'
import { getOwnedProject } from '../projects/queries'
import type { Db, Id } from '../../lib/ctx'

export const getOwnedCall = async (
  ctx: Db,
  userId: Id<'users'>,
  id: Id<'calls'>,
) => {
  const call = await ctx.db.get('calls', id)
  if (!call) throw new ConvexError('Call not found.')
  await getOwnedProject(ctx, userId, call.projectId)
  return call
}

export const linesOf = (ctx: Db, callId: Id<'calls'>) => {
  return ctx.db
    .query('callLines')
    .withIndex('by_call', (q) => q.eq('callId', callId))
}

/** Whether `storageId` is a kept filler, like "One moment.", which nothing may delete. */
export const isFiller = async (ctx: Db, storageId: Id<'_storage'>) =>
  (await ctx.db
    .query('fillers')
    .withIndex('by_storageId', (q) => q.eq('storageId', storageId))
    .first()) !== null
