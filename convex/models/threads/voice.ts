import { listMessages } from '@convex-dev/agent'
import { ConvexError, v } from 'convex/values'
import { components, internal } from '../../_generated/api'
import { internalMutation } from '../../_generated/server'
import { audioChat, audioVoiceFor, bytesToBase64 } from '../../lib/audio'
import schema from '../../schema'
import { getOwnedProject } from '../projects/queries'
import { metered } from '../../lib/budget'
import { MODELS } from '../../lib/models'
import { ensureMainThread } from './functions'
import { instructionsFor } from './lead'
import type { AudioVoice } from '../../lib/audio'
import type { ActionCtx, Id } from '../../lib/ctx'
import type { Language } from '../../lib/models'

/** The assistant's one chat, where a voice turn goes, and who answers. */
const prepare = internalMutation({
  args: {
    userId: v.id('users'),
    projectId: v.id('projects'),
    botId: v.optional(v.id('bots')),
  },
  returns: v.object({
    threadId: v.string(),
    project: schema.doc('projects'),
    bot: v.union(schema.doc('bots'), v.null()),
  }),
  handler: async (ctx, { userId, projectId, botId }) => {
    const project = await getOwnedProject(ctx, userId, projectId)
    const bot = botId ? await ctx.db.get('bots', botId) : null
    if (botId && bot?.projectId !== projectId) {
      throw new ConvexError('Assistant not found.')
    }
    const threadId = await ensureMainThread(ctx, project, bot)
    return { threadId, project, bot }
  },
})

/** The chat so far as text, oldest first, for the audio model. */
const history = async (ctx: ActionCtx, threadId: string) => {
  const { page } = await listMessages(ctx, components.agent, {
    threadId,
    paginationOpts: { numItems: 20, cursor: null },
    excludeToolMessages: true,
  })
  return page
    .sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder)
    .flatMap((m) => {
      const role = m.message?.role
      const content = m.text?.trim()
      return content && (role === 'user' || role === 'assistant')
        ? [{ role, content }]
        : []
    })
}

export const concat = (chunks: Array<Uint8Array>) => {
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const chunk of chunks) {
    all.set(chunk, at)
    at += chunk.length
  }
  return all
}

/**
 * The live answer to a call turn: an audio chat model hears the call's
 * WAV clip after the chat so far and answers in voice, passing the audio
 * to `onAudio` as it streams. No tools, so the call only plays it when
 * routing says none are needed. Its cost is kept when it finishes; one
 * stopped by `abortSignal` throws. Saving the words is up to the caller.
 */
export const answerAloud = async (
  ctx: ActionCtx,
  turn: {
    userId: Id<'users'>
    projectId: Id<'projects'>
    botId?: Id<'bots'>
    /** The clip, a WAV. */
    clip: Uint8Array
    timeZone?: string
    cutOff?: boolean
    /** From the call's settings: a voice instead of the assistant's own, and the language. */
    voice?: AudioVoice
    language?: Language
  },
  onAudio: (pcm: Uint8Array, transcript: string) => Promise<void> | void,
  abortSignal: AbortSignal,
) => {
  const { threadId, project, bot } = await ctx.runMutation(
    internal.api.voice.prepare,
    { userId: turn.userId, projectId: turn.projectId, botId: turn.botId },
  )
  if (turn.clip.byteLength > 10 * 1024 * 1024) {
    throw new ConvexError('Recordings can be at most 10 MB.')
  }
  const audio = bytesToBase64(turn.clip)
  const said = await history(ctx, threadId)
  const name = (bot ?? project).name
  const answer = await metered(
    ctx,
    { userId: turn.userId, model: MODELS.audioChat, estimate: 0.05 },
    async () => {
      const spoken = await audioChat(
        {
          instructions: instructionsFor(project, bot, {
            via: 'voice',
            timeZone: turn.timeZone,
            cutOff: turn.cutOff,
            language: turn.language,
          }),
          history: said,
          audio,
          format: 'wav',
          voice: turn.voice ?? audioVoiceFor(name),
        },
        onAudio,
        abortSignal,
      )
      return { result: spoken, cost: spoken.cost }
    },
  )
  await ctx.runMutation(internal.api.usage.record, {
    projectId: project._id,
    threadId,
    kind: 'voice',
    label: `${name} (audio chat)`,
    aiCost: answer.cost,
    inputTokens: answer.inputTokens,
    outputTokens: answer.outputTokens,
  })
  return { project, bot, transcript: answer.transcript }
}

export const voiceApi = { prepare }
