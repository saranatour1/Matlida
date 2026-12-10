'use node'

import {
  experimental_generateVideo as generateVideo,
  experimental_startVideo as startVideo,
} from 'ai'
import { v } from 'convex/values'
import { internal } from '../../_generated/api'
import { internalAction } from '../../_generated/server'
import { videoModel } from '../../lib/ai'
import { chargeSpent, metered } from '../../lib/budget'
import { gatewayCost } from '../usage/functions'
import { videosTable } from './table'
import type { ActionCtx } from '../../_generated/server'
import type { Id } from '../../lib/ctx'

const FORMATS = {
  wide: { aspectRatio: '16:9', resolution: '1280x720' },
  tall: { aspectRatio: '9:16', resolution: '720x1280' },
} as const

/** How often a started video is checked on. */
const CHECK_MS = 20_000

/** What the gateway says when this deployment can't start videos in the background yet. */
const NO_ASYNC = /asynchronous video generation is not configured/i

const vJob = {
  id: v.id('videos'),
  userId: v.id('users'),
  projectId: v.id('projects'),
  threadId: v.string(),
  model: v.string(),
}

type Job = {
  id: Id<'videos'>
  projectId: Id<'projects'>
  threadId: string
  model: string
}

const failed = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong.'

/** Saves the finished video, records what it cost, and shows it. */
const land = async (
  ctx: ActionCtx,
  { id, projectId, threadId, model }: Job,
  video: { bytes: Uint8Array<ArrayBuffer>; mediaType: string },
  cost: number,
) => {
  const storageId = await ctx.storage.store(
    new Blob([video.bytes], { type: video.mediaType }),
  )
  await ctx.runMutation(internal.api.usage.record, {
    projectId,
    threadId,
    kind: 'media',
    label: 'Video',
    model,
    aiCost: cost,
    inputTokens: 0,
    outputTokens: 0,
  })
  await ctx.runMutation(internal.api.videos.finish, { id, storageId })
}

/**
 * Starts the video at the gateway, then checks on it every 20 seconds
 * (`check`). Where the gateway can't start one in the background, it waits
 * for the video instead, which fails past about five minutes. In Node,
 * because a video and its copies outgrow the default runtime's 64 MB.
 */
const make = internalAction({
  args: {
    ...vJob,
    prompt: v.string(),
    shape: videosTable.validator.fields.shape,
    deadline: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { prompt, shape, deadline, ...job }) => {
    const model = videoModel(job.model)
    const options = { model, prompt, duration: 8, ...FORMATS[shape] }
    try {
      const operation = await metered(
        ctx,
        { userId: job.userId, model: job.model, estimate: 0.8 },
        async () => ({
          result: (await startVideo(options)).operation,
          cost: 0,
        }),
      )
      await ctx.scheduler.runAfter(CHECK_MS, internal.api.videoMake.check, {
        ...job,
        operation: String(operation),
        deadline,
      })
    } catch (error) {
      if (!NO_ASYNC.test(failed(error))) {
        await ctx.runMutation(internal.api.videos.finish, {
          id: job.id,
          error: failed(error),
        })
        return null
      }
      try {
        const { video, providerMetadata } = await metered(
          ctx,
          { userId: job.userId, model: job.model, estimate: 0.8 },
          async () => {
            const made = await generateVideo(options)
            return { result: made, cost: gatewayCost(made.providerMetadata) }
          },
        )
        await land(
          ctx,
          job,
          { bytes: new Uint8Array(video.uint8Array), mediaType: video.mediaType },
          gatewayCost(providerMetadata),
        )
      } catch (waitError) {
        await ctx.runMutation(internal.api.videos.finish, {
          id: job.id,
          error: failed(waitError),
        })
      }
    }
    return null
  },
})

/** One check on a started video: wait more, save it, or say why it failed. */
const check = internalAction({
  args: { ...vJob, operation: v.string(), deadline: v.number() },
  returns: v.null(),
  handler: async (ctx, { operation, deadline, userId, ...job }) => {
    const model = videoModel(job.model)
    try {
      const status = await model.getStatus({ operation })
      if (status.status === 'error') throw new Error(status.error)
      if (status.status === 'pending') {
        // Past the deadline the give-up has already said it failed.
        if (Date.now() + CHECK_MS < deadline) {
          await ctx.scheduler.runAfter(
            CHECK_MS,
            internal.api.videoMake.check,
            { ...job, userId, operation, deadline },
          )
        }
        return null
      }
      const { videos, providerMetadata } = await model.download({ operation })
      const video = videos.at(0)
      if (video?.type !== 'base64') throw new Error('No video came back.')
      const cost = gatewayCost(providerMetadata)
      await chargeSpent(ctx, userId, cost)
      await land(
        ctx,
        job,
        {
          bytes: new Uint8Array(Buffer.from(video.data, 'base64')),
          mediaType: video.mediaType,
        },
        cost,
      )
    } catch (error) {
      await ctx.runMutation(internal.api.videos.finish, {
        id: job.id,
        error: failed(error),
      })
    }
    return null
  },
})

export const videoMakeApi = { make, check }
