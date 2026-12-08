import { zid } from 'convex-helpers/server/zod4'
import { literals } from 'convex-helpers/validators'
import { ConvexError, v } from 'convex/values'
import { z } from 'zod'
import { generateSpeech } from 'ai'
import { internal } from '../../_generated/api'
import {
  internalAction,
  internalMutation,
  internalQuery,
} from '../../_generated/server'
import { speechModel } from '../../lib/ai'
import { metered } from '../../lib/budget'
import { hedged } from '../../lib/hedged'
import {
  AUDIO_VOICES,
  PCM_RATE,
  bytesToBase64,
  pcmToWav,
} from '../../lib/audio'
import {
  GOODBYE_WORD,
  JEV_THRESHOLDS,
  OPEN_CALL,
  saidGoodbye,
} from '../../lib/decide'
import { zAuthedAction, zAuthedMutation } from '../../lib/functions'
import { LANGUAGES, MODELS, VOICES, voiceFor } from '../../lib/models'
import { takePieces } from '../../lib/sentences'
import {
  addCallLine,
  hangUpScore,
  quickScore,
  updateLiveTurn,
} from '../calls/functions'
import { getOwnedCall } from '../calls/queries'
import { turnStatus } from '../calls/table'
import { getOwnedProject } from '../projects/queries'
import { gatewayCost } from '../usage/functions'
import {
  postMessage,
  runReply,
  saveReply,
  transcribeClip,
  zTimeZone,
} from './chat'
import { ensureMainThread } from './functions'
import { concat, speakWith } from './voice'
import type { Infer, ObjectType } from 'convex/values'
import type { ActionCtx, Id, MutationCtx } from '../../lib/ctx'
import type { Language } from '../../lib/models'

/** How long a spoken reply stays in storage, long enough to play it. */
const AUDIO_TTL_MS = 10 * 60_000
/** Replies past this many characters stay in the chat but aren't read out. */
const MAX_SPOKEN = 2000
/** Speech that takes longer than this gives up, so a call never waits on it forever. */
export const SPEECH_TIMEOUT_MS = 15_000
/** Said while a reply is on its way, from audio voiced once and kept (`fillers`). */
const FILLER = 'One moment.'
const FILLER_AFTER_MS = 1500

/** `postMessage` for a call turn, which runs in an action. */
const post = internalMutation({
  args: {
    userId: v.id('users'),
    projectId: v.id('projects'),
    botId: v.optional(v.id('bots')),
    prompt: v.string(),
  },
  returns: v.object({
    threadId: v.string(),
    promptMessageId: v.string(),
    command: v.optional(v.string()),
  }),
  handler: async (ctx, { userId, ...message }) =>
    await postMessage(ctx, userId, message),
})

/** Deletes a spoken reply once it has had time to play. */
const forget = internalMutation({
  args: { storageId: v.id('_storage') },
  returns: v.null(),
  handler: async (ctx, { storageId }) => {
    await ctx.storage.delete(storageId)
    return null
  },
})

const synthesize = async (
  ctx: ActionCtx,
  userId: Id<'users'>,
  text: string,
  spokenBy: (typeof VOICES)[number],
) => {
  const { audio } = await metered(
    ctx,
    { userId, model: MODELS.speech, estimate: 0.01 },
    async () => {
      const spoken = await generateSpeech({
        model: speechModel,
        text: text.slice(0, MAX_SPOKEN),
        voice: spokenBy,
        abortSignal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
      })
      return { result: spoken, cost: gatewayCost(spoken.providerMetadata) }
    },
  )
  return audio
}

type Speech = Awaited<ReturnType<typeof synthesize>>

/**
 * Past this, a reply's first piece is voiced a second time and whichever
 * comes back first plays: the speech model's time for one sentence ranges
 * from half a second to nearly two. At 0.7 s it went twice on most turns.
 */
const SPEECH_AGAIN_MS = 1000

/** A first piece up to this size goes in the live turn itself, so it plays without a trip to file storage. */
const INLINE_MAX_BYTES = 256 * 1024

/** `audio` as a `data:` URL, to put in the live turn. */
const inline = (audio: Speech) => ({
  url: `data:${audio.mediaType};base64,${bytesToBase64(audio.uint8Array)}`,
})

const store = async (ctx: ActionCtx, audio: Speech) => {
  const storageId = await ctx.storage.store(
    new Blob([new Uint8Array(audio.uint8Array)], { type: audio.mediaType }),
  )
  return { storageId, url: (await ctx.storage.getUrl(storageId)) ?? '' }
}

/** Speech for `text`, stored and deleted after 10 minutes. Returns its URL. */
const speak = async (
  ctx: ActionCtx,
  userId: Id<'users'>,
  text: string,
  name: string,
) => {
  const { storageId, url } = await store(
    ctx,
    await synthesize(ctx, userId, text, voiceFor(name)),
  )
  await ctx.scheduler.runAfter(AUDIO_TTL_MS, internal.api.calls.forget, {
    storageId,
  })
  return url
}

const filler = { voice: literals(...VOICES), text: v.string() }
const keptFiller = v.object({ storageId: v.id('_storage'), url: v.string() })

/** A kept filler's audio, or null when it hasn't been voiced yet. */
const fillerFor = internalQuery({
  args: filler,
  returns: v.union(keptFiller, v.null()),
  handler: async (ctx, { voice, text }) => {
    const kept = await ctx.db
      .query('fillers')
      .withIndex('by_voice_and_text', (q) =>
        q.eq('voice', voice).eq('text', text),
      )
      .first()
    const url = kept && (await ctx.storage.getUrl(kept.storageId))
    return kept && url ? { storageId: kept.storageId, url } : null
  },
})

/** Keeps a newly voiced filler. When two were voiced at once, the first one stays and this one is deleted. */
const keepFiller = internalMutation({
  args: { ...filler, storageId: v.id('_storage') },
  returns: keptFiller,
  handler: async (ctx, { voice, text, storageId }) => {
    const kept = await ctx.db
      .query('fillers')
      .withIndex('by_voice_and_text', (q) =>
        q.eq('voice', voice).eq('text', text),
      )
      .first()
    if (kept) await ctx.storage.delete(storageId)
    else await ctx.db.insert('fillers', { voice, text, storageId })
    const id = kept?.storageId ?? storageId
    return { storageId: id, url: (await ctx.storage.getUrl(id)) ?? '' }
  },
})

/** "One moment." in `voice`: the kept audio, or voiced now and kept for next time. */
const fillerAudio = async (
  ctx: ActionCtx,
  userId: Id<'users'>,
  voice: (typeof VOICES)[number],
) => {
  const kept = await ctx.runQuery(internal.api.calls.fillerFor, {
    voice,
    text: FILLER,
  })
  if (kept) return kept
  const { storageId } = await store(
    ctx,
    await synthesize(ctx, userId, FILLER, voice),
  )
  return await ctx.runMutation(internal.api.calls.keepFiller, {
    voice,
    text: FILLER,
    storageId,
  })
}

/** Voices a call's filler ahead of its first wait. */
const recordFiller = internalAction({
  args: { userId: v.id('users'), voice: literals(...VOICES) },
  returns: v.null(),
  handler: async (ctx, { userId, voice }) => {
    await fillerAudio(ctx, userId, voice)
    return null
  },
})

/** A turn's statuses while it runs. A new turn cancels one still in them. */
const RUNNING = new Set(['hearing', 'thinking', 'speaking'])

/**
 * How long a turn may run before it counts as dead: an action's 10-minute
 * limit, and a little more. `turnFinished` closes it then if it never did.
 */
const TURN_LIMIT_MS = 10 * 60_000 + 30_000

/** What a call turn works from. */
const turnArgs = {
  userId: v.id('users'),
  projectId: v.id('projects'),
  botId: v.optional(v.id('bots')),
  threadId: v.string(),
  callId: v.id('calls'),
  storageId: v.id('_storage'),
  /** The live turn the browser watches. */
  liveKey: v.string(),
  /** When the turn started, for how long the reply took. */
  startedAt: v.number(),
  timeZone: v.optional(v.string()),
  interrupted: v.optional(v.boolean()),
  fast: v.optional(v.boolean()),
  voice: v.optional(literals(...VOICES)),
  audioVoice: v.optional(literals(...AUDIO_VOICES)),
  /** An ISO 639-1 code, checked by `startTurn`. */
  language: v.optional(v.string()),
}
type TurnArgs = ObjectType<typeof turnArgs>

/**
 * One turn of a call, from the browser once you stop talking: records it as
 * the call's current turn and schedules `answerTurn`, straight away. A turn
 * still running on the call is cancelled first, so only one ever runs and a
 * reply you talked over stops instead of finishing unheard. The browser
 * watches the live turn `liveKey` for the reply's pieces.
 */
const startTurn = zAuthedMutation({
  args: {
    projectId: zid('projects'),
    botId: zid('bots').optional(),
    storageId: zid('_storage'),
    timeZone: zTimeZone.optional(),
    /** The call, from its first turn or `calls.answer`. Unset starts one. */
    callId: zid('calls').optional(),
    /** You talked over the last reply, so it's marked cut off. */
    interrupted: z.boolean().optional(),
    /** The live turn to fill: made by the browser so it can watch from the start. */
    liveKey: z.string().min(8).max(64),
    /** Fast voice: one audio chat model hears and answers, without tools. The recording is a WAV. */
    fast: z.boolean().optional(),
    /** A voice picked in the call's settings, instead of the assistant's own. */
    voice: z.enum(VOICES).optional(),
    /** The same, for Fast voice, which has its own voices. */
    audioVoice: z.enum(AUDIO_VOICES).optional(),
    /** The language to hear and speak, as an ISO 639-1 code. Unset means whatever you speak. */
    language: z
      .enum(Object.keys(LANGUAGES) as [Language, ...Array<Language>])
      .optional(),
  },
  handler: async (ctx, { callId: given, ...turn }) => {
    const project = await getOwnedProject(ctx, ctx.userId, turn.projectId)
    const bot = turn.botId ? await ctx.db.get('bots', turn.botId) : null
    if (turn.botId && bot?.projectId !== project._id) {
      throw new ConvexError('Assistant not found.')
    }
    // The reply goes to the assistant's one thread, whatever the call started on.
    const threadId = await ensureMainThread(ctx, project, bot)
    // Voice this call's "One moment." before it's needed, if it never was.
    if (!turn.fast) {
      const voice = turn.voice ?? voiceFor((bot ?? project).name)
      const kept = await ctx.db
        .query('fillers')
        .withIndex('by_voice_and_text', (q) =>
          q.eq('voice', voice).eq('text', FILLER),
        )
        .first()
      if (!kept) {
        await ctx.scheduler.runAfter(0, internal.api.calls.recordFiller, {
          userId: ctx.userId,
          voice,
        })
      }
    }
    let callId = given
    if (callId) {
      const call = await getOwnedCall(ctx, ctx.userId, callId)
      if (call.turn && RUNNING.has(call.turn.status)) {
        // One already running stops itself at its next `isCurrent` check.
        const job =
          call.turn.job &&
          (await ctx.db.system.get('_scheduled_functions', call.turn.job))
        if (job && job.state.kind === 'pending') {
          await ctx.scheduler.cancel(job._id)
        }
        await updateLiveTurn(ctx, {
          key: call.turn.key,
          userId: ctx.userId,
          done: true,
        })
      }
    } else {
      callId = await ctx.db.insert('calls', {
        projectId: project._id,
        botId: bot?._id,
        threadId,
      })
    }
    await updateLiveTurn(ctx, { key: turn.liveKey, userId: ctx.userId })
    await ctx.scheduler.runAfter(AUDIO_TTL_MS, internal.api.calls.forgetLive, {
      key: turn.liveKey,
    })
    const job = await ctx.scheduler.runAfter(0, internal.api.calls.answerTurn, {
      ...turn,
      userId: ctx.userId,
      threadId,
      callId,
      startedAt: Date.now(),
    })
    await ctx.scheduler.runAfter(
      TURN_LIMIT_MS,
      internal.api.calls.turnFinished,
      {
        callId,
        liveKey: turn.liveKey,
        error: 'The reply took too long.',
      },
    )
    await ctx.db.patch('calls', callId, {
      turn: { key: turn.liveKey, job, status: 'hearing' },
    })
    return { callId, threadId }
  },
})

/**
 * Answers a call turn: Fast voice or the assistant. However it ends,
 * `turnFinished` closes it, so the browser never waits on a turn that died.
 */
const answerTurn = internalAction({
  args: turnArgs,
  returns: v.null(),
  handler: async (ctx, turn) => {
    const finished = { callId: turn.callId, liveKey: turn.liveKey }
    try {
      await (turn.fast ? fastTurn(ctx, turn) : replyTo(ctx, turn))
    } catch (error) {
      await ctx.runMutation(internal.api.calls.turnFinished, {
        ...finished,
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    }
    await ctx.runMutation(internal.api.calls.turnFinished, finished)
    return null
  },
})

/**
 * Past this, a turn's clip is sent to be transcribed a second time and the
 * first answer is used: on dev it usually took 0.5 to 2 s, and now and then 9.
 */
const HEAR_AGAIN_MS = 1500

/** What the turn's clip says. When nothing, the live turn is closed and the result is empty. */
const hearTurn = async (ctx: ActionCtx, turn: TurnArgs) => {
  const heard = await transcribeClip(
    ctx,
    turn.userId,
    turn.storageId,
    turn.language as Language | undefined,
    HEAR_AGAIN_MS,
  )
  if (!heard.text) {
    await ctx.runMutation(internal.api.calls.updateLive, {
      key: turn.liveKey,
      userId: turn.userId,
      heard: '',
      done: true,
    })
  }
  return { text: heard.text, aiCost: gatewayCost(heard.providerMetadata) }
}

/** `promise`'s value, or null if it takes longer than `ms`. */
const within = async <T>(promise: Promise<T>, ms: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  try {
    return await Promise.race([promise, late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Everything a heard turn saves, in one write: the message in the chat, the
 * call's line, what listening cost, the live turn, and the call's status.
 */
const heard = internalMutation({
  args: {
    userId: v.id('users'),
    projectId: v.id('projects'),
    botId: v.optional(v.id('bots')),
    threadId: v.string(),
    callId: v.id('calls'),
    liveKey: v.string(),
    interrupted: v.optional(v.boolean()),
    text: v.string(),
    aiCost: v.number(),
  },
  returns: v.object({
    promptMessageId: v.string(),
    command: v.optional(v.string()),
    speaker: v.string(),
    /** The assistant's own model, which answers when a quick answer won't do. */
    model: v.string(),
    /** Still the call's turn: a newer one hasn't taken over. */
    current: v.boolean(),
  }),
  handler: async (ctx, turn) => {
    const who = turn.botId
      ? await ctx.db.get('bots', turn.botId)
      : await ctx.db.get('projects', turn.projectId)
    const posted = await postMessage(ctx, turn.userId, {
      projectId: turn.projectId,
      botId: turn.botId,
      prompt: turn.text.slice(0, 4000),
    })
    await addCallLine(ctx, {
      callId: turn.callId,
      projectId: turn.projectId,
      threadId: turn.threadId,
      who: 'you',
      text: turn.text,
      afterCutOff: turn.interrupted,
    })
    await ctx.db.insert('usage', {
      projectId: turn.projectId,
      threadId: turn.threadId,
      kind: 'voice',
      label: 'Listening',
      aiCost: turn.aiCost,
      inputTokens: 0,
      outputTokens: 0,
    })
    await updateLiveTurn(ctx, {
      key: turn.liveKey,
      userId: turn.userId,
      heard: turn.text,
    })
    const current = await setStatus(ctx, turn.callId, turn.liveKey, 'thinking')
    return {
      promptMessageId: posted.promptMessageId,
      command: posted.command,
      speaker: who?.name ?? '',
      model: who?.model ?? MODELS.chat,
      current,
    }
  },
})

/** Moves the call's turn along, unless a newer turn took its place. Returns whether it's still the call's turn. */
const setStatus = async (
  ctx: MutationCtx,
  callId: Id<'calls'>,
  key: string,
  status: Infer<typeof turnStatus>,
  note?: string,
) => {
  const call = await ctx.db.get('calls', callId)
  if (call?.turn?.key !== key) return false
  await ctx.db.patch('calls', callId, {
    turn: { ...call.turn, status, ...(note ? { note } : {}) },
  })
  return true
}

const setTurn = internalMutation({
  args: { callId: v.id('calls'), key: v.string(), status: turnStatus },
  returns: v.null(),
  handler: async (ctx, { callId, key, status }) => {
    await setStatus(ctx, callId, key, status)
    return null
  },
})

/** Whether `key` is still the call's turn, or a newer one took over. */
const isCurrent = internalQuery({
  args: { callId: v.id('calls'), key: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { callId, key }) =>
    (await ctx.db.get('calls', callId))?.turn?.key === key,
})

const GOODBYE = `Talk soon. ${GOODBYE_WORD}.`
/** How long a turn waits on whether a quick answer will do. Past it, the assistant answers with its tools. */
const QUICK_WAIT_MS = 1000

type OnText = NonNullable<Parameters<typeof runReply>[1]['onText']>

/**
 * Starts a reply whose text is held back until `release` passes it on, all
 * that came so far first. `drop` stops it and waits for it to end.
 */
const startHeld = <T>(
  start: (onText: OnText) => { done: Promise<T>; stop: () => void },
) => {
  const held: Array<Parameters<OnText>> = []
  let onText: OnText | undefined
  const run = start((...text) => (onText ? onText(...text) : held.push(text)))
  run.done.catch(() => undefined)
  return {
    release: (to: OnText) => {
      for (const text of held.splice(0)) to(...text)
      onText = to
      return run.done
    },
    drop: async () => {
      run.stop()
      await run.done.catch(() => undefined)
    },
  }
}

/** The assistant's spoken reply to a call turn. */
const replyTo = async (ctx: ActionCtx, turn: TurnArgs) => {
  const { userId, callId, liveKey: key } = turn
  const queueMs = Date.now() - turn.startedAt
  // Read while it's still hearing you, so deciding how to answer starts as soon as your words are in.
  const earlier = ctx.runQuery(internal.api.calls.conversation, { callId })
  earlier.catch(() => undefined)
  const words = await hearTurn(ctx, turn)
  if (!words.text) return null
  const heardMs = Date.now() - turn.startedAt
  const conversation = [
    ...(await earlier),
    { role: 'user' as const, text: words.text },
  ]
  const judging = hangUpScore(ctx, userId, {
    about: OPEN_CALL,
    conversation,
  })
  const scoring = quickScore(ctx, userId, conversation)
  const deciding = within(scoring, QUICK_WAIT_MS)
  const said = await ctx.runMutation(internal.api.calls.heard, {
    userId,
    projectId: turn.projectId,
    botId: turn.botId,
    threadId: turn.threadId,
    callId,
    liveKey: key,
    interrupted: turn.interrupted,
    text: words.text,
    aiCost: words.aiCost,
  })
  const stop = new AbortController()
  const current = async () => {
    if (stop.signal.aborted) return false
    const still: boolean = await ctx.runQuery(internal.api.calls.isCurrent, {
      callId,
      key,
    })
    if (!still) stop.abort()
    return still
  }
  let buffer = ''
  let spoken = 0
  let textMs: number | undefined
  let firstMs: number | undefined
  let speaking = Promise.resolve()
  /** Who answers, shown on the call with the first piece: the assistant's model unless routed to a quick answer. */
  let model = said.model
  const say = (piece: string, name: string) => {
    const text = piece.slice(0, MAX_SPOKEN - spoken)
    if (!text || stop.signal.aborted) return
    const first = spoken === 0
    spoken += text.length
    const voice = () =>
      synthesize(ctx, userId, text, turn.voice ?? voiceFor(name))
    // The first piece is waited on in silence, so it gets a second try and skips file storage.
    const audio = first ? hedged(voice, SPEECH_AGAIN_MS) : voice()
    audio.catch(() => undefined)
    speaking = speaking.then(async () => {
      const spokenAudio = await audio
      if (!(await current())) return
      const ready =
        first && spokenAudio.uint8Array.length <= INLINE_MAX_BYTES
          ? inline(spokenAudio)
          : await store(ctx, spokenAudio)
      if (firstMs === undefined) {
        firstMs = Date.now() - turn.startedAt
        await ctx.runMutation(internal.api.calls.setTurn, {
          callId,
          key,
          status: 'speaking',
        })
      }
      await ctx.runMutation(internal.api.calls.updateLive, {
        key,
        userId,
        piece: { text, ...ready },
        ...(first ? { model } : {}),
      })
    })
  }
  const speakText: OnText = (delta, who) => {
    textMs ??= Date.now() - turn.startedAt
    buffer += delta
    const ready = takePieces(buffer, { first: spoken === 0, final: false })
    buffer = ready.rest
    for (const piece of ready.pieces) say(piece, (who.bot ?? who.project).name)
  }
  const reply = (quick: boolean, signal: AbortSignal, onText: OnText) =>
    runReply(ctx, {
      threadId: turn.threadId,
      promptMessageId: said.promptMessageId,
      command: said.command,
      timeZone: turn.timeZone,
      via: 'voice',
      cutOff: turn.interrupted,
      language: turn.language as Language | undefined,
      quick,
      // Saved once chosen, so one dropped for the assistant leaves no trace.
      unsaved: quick,
      abortSignal: signal,
      onText,
    })
  // The quick answer starts as soon as your words are saved, while Jev
  // decides whether it will do, and is held back until then.
  const early =
    said.command || !said.current
      ? undefined
      : startHeld((onText) => {
          const held = new AbortController()
          stop.signal.addEventListener('abort', () => held.abort())
          return {
            done: reply(true, held.signal, onText),
            stop: () => held.abort(),
          }
        })
  const quickness = said.command ? null : await deciding
  const quick =
    !said.command &&
    quickness !== null &&
    quickness >= JEV_THRESHOLDS.quickReply
  if (!quick) await early?.drop()
  if (quick) model = MODELS.quickVoice
  // Kept once Jev answers, even too late to use, so the wait can be tuned.
  const routed = said.command
    ? Promise.resolve(null)
    : scoring.then((score) =>
        ctx.runMutation(internal.api.judgments.record, {
          userId,
          kind: 'voice_route',
          model: MODELS.callDecide,
          scores: { quick: score },
          outcome:
            quickness === null ? 'too_slow' : quick ? 'quick' : 'assistant',
        }),
      )
  // A newer turn may have started while the reply was being routed.
  if (!said.current || !(await current())) {
    await early?.drop()
    await routed
    return null
  }
  let text = ''
  let hangUp = false
  /** "One moment." while the reply is on its way. Without it, the reply still comes. */
  const holdOn = (name: string) => {
    const ready = fillerAudio(ctx, userId, turn.voice ?? voiceFor(name))
    ready.catch(() => undefined)
    speaking = speaking.then(async () => {
      const kept = await ready.catch(() => null)
      if (!kept || !(await current())) return
      await ctx.runMutation(internal.api.calls.updateLive, {
        key,
        userId,
        piece: { text: FILLER, ...kept },
      })
    })
  }
  const holding = quick
    ? undefined
    : setTimeout(() => {
        if (spoken === 0 && !stop.signal.aborted) holdOn(said.speaker)
      }, FILLER_AFTER_MS)
  try {
    const answered = await (quick && early
      ? early.release(speakText)
      : reply(false, stop.signal, speakText))
    if (quick) {
      await saveReply(ctx, {
        threadId: turn.threadId,
        promptMessageId: said.promptMessageId,
        ...answered,
      })
    }
    text = answered.text
    const name = (answered.bot ?? answered.project).name
    for (const piece of takePieces(buffer, {
      first: spoken === 0,
      final: true,
    }).pieces) {
      say(piece, name)
    }
    const goodbye = saidGoodbye(text.trim())
    const over = (await judging) >= JEV_THRESHOLDS.hangUp
    if (text.trim() && !stop.signal.aborted) {
      hangUp = goodbye || over
      const english = (turn.language ?? 'en') === 'en'
      if (over && !goodbye && english) {
        say(GOODBYE, name)
        text = `${text.trim()} ${GOODBYE}`
      }
      await speaking
      await ctx.runMutation(internal.api.judgments.record, {
        userId,
        kind: 'hang_up',
        model: MODELS.callDecide,
        scores: { over: await judging },
        outcome: goodbye ? 'said_goodbye' : over ? 'hung_up' : 'kept_talking',
      })
    }
    await speaking
  } catch (error) {
    // A newer turn stopped this one: nothing more to say.
    if (!stop.signal.aborted) throw error
  } finally {
    clearTimeout(holding)
    await speaking.catch(() => undefined)
    await ctx.runMutation(internal.api.calls.updateLive, {
      key,
      userId,
      done: true,
      ...(hangUp && !stop.signal.aborted ? { hangUp: true } : {}),
    })
    if (text.trim() && !stop.signal.aborted) {
      await ctx.runMutation(internal.api.calls.addLine, {
        callId,
        projectId: turn.projectId,
        threadId: turn.threadId,
        who: 'them',
        text,
        ms: Date.now() - turn.startedAt,
        queueMs,
        heardMs,
        textMs,
        firstMs,
      })
    }
    // Waited on last: a late routing score shouldn't hold up the turn.
    await routed
  }
}

/**
 * When a turn ends, with `error` when it failed: its live turn is closed, so
 * the browser never waits on a turn that died, and the call's status says how
 * it went, unless a newer turn took over. Also run when a turn's time is up,
 * which only fails one still running.
 */
const turnFinished = internalMutation({
  args: {
    callId: v.id('calls'),
    liveKey: v.string(),
    error: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { callId, liveKey, error }) => {
    const call = await ctx.db.get('calls', callId)
    if (call?.turn?.key === liveKey && !RUNNING.has(call.turn.status)) {
      return null
    }
    const live = await ctx.db
      .query('liveTurns')
      .withIndex('by_key', (q) => q.eq('key', liveKey))
      .unique()
    if (live && !live.done) {
      await ctx.db.patch('liveTurns', live._id, {
        done: true,
        ...(error ? { error: "Couldn't reach the assistant. Try again." } : {}),
      })
    }
    await setStatus(
      ctx,
      callId,
      liveKey,
      error ? 'failed' : 'done',
      error?.slice(0, 300),
    )
    return null
  },
})

/** Seconds of reply audio per piece: a short first one so it starts soon, then longer ones. */
const FIRST_PIECE_BYTES = PCM_RATE * 2 * 0.6
const PIECE_BYTES = PCM_RATE * 2 * 2

/**
 * A Fast voice turn: an audio chat model hears the recording and answers in
 * voice, cut into pieces as it streams so it starts playing early. Saved to
 * the chat and the call's transcript like any turn. No tools.
 */
const fastTurn = async (ctx: ActionCtx, fast: TurnArgs) => {
  const { userId, callId, liveKey: key } = fast
  const queueMs = Date.now() - fast.startedAt
  const live = (update: {
    heard?: string
    piece?: { text: string; url: string; storageId: Id<'_storage'> }
    model?: string
    done?: boolean
    hangUp?: boolean
  }) =>
    ctx.runMutation(internal.api.calls.updateLive, { key, userId, ...update })
  let pending: Array<Uint8Array> = []
  let pendingBytes = 0
  let saidChars = 0
  let heardMs: number | undefined
  let firstMs: number | undefined
  let speaking = Promise.resolve()
  const flush = (transcript: string) => {
    if (!pendingBytes) return
    const pcm = concat(pending)
    const text = transcript.slice(saidChars)
    pending = []
    pendingBytes = 0
    saidChars = transcript.length
    speaking = speaking.then(async () => {
      const storageId = await ctx.storage.store(
        new Blob([pcmToWav(pcm)], { type: 'audio/wav' }),
      )
      await ctx.scheduler.runAfter(AUDIO_TTL_MS, internal.api.calls.forget, {
        storageId,
      })
      const first = firstMs === undefined
      if (first) {
        firstMs = Date.now() - fast.startedAt
        await ctx.runMutation(internal.api.calls.setTurn, {
          callId,
          key,
          status: 'speaking',
        })
      }
      const url = (await ctx.storage.getUrl(storageId)) ?? ''
      await live({
        piece: { text, url, storageId },
        ...(first ? { model: MODELS.audioChat } : {}),
      })
    })
  }
  let spoken
  try {
    spoken = await speakWith(ctx, {
      userId,
      projectId: fast.projectId,
      botId: fast.botId,
      storageId: fast.storageId,
      timeZone: fast.timeZone,
      voice: fast.audioVoice,
      language: fast.language as Language | undefined,
      cutOff: fast.interrupted,
      onHeard: (text) => {
        heardMs = Date.now() - fast.startedAt
        return live({ heard: text })
      },
      onAudio: (pcm, transcript) => {
        pending.push(pcm)
        pendingBytes += pcm.length
        if (pendingBytes >= (saidChars ? PIECE_BYTES : FIRST_PIECE_BYTES)) {
          flush(transcript)
        }
      },
    })
    // A silent clip's cut-off reply isn't played.
    if (spoken.heard) flush(spoken.reply)
    await speaking
  } finally {
    await speaking.catch(() => undefined)
    await live({
      done: true,
      ...(spoken?.heard && saidGoodbye(spoken.reply.trim())
        ? { hangUp: true }
        : {}),
    })
  }
  if (!spoken.heard) return
  await ctx.runMutation(internal.api.voice.save, {
    threadId: spoken.threadId,
    heard: spoken.heard,
    reply: spoken.reply,
    agentName: (spoken.bot ?? spoken.project).name,
  })
  await ctx.runMutation(internal.api.calls.addLine, {
    callId,
    projectId: fast.projectId,
    botId: fast.botId,
    threadId: spoken.threadId,
    who: 'you',
    text: spoken.heard,
    afterCutOff: fast.interrupted,
  })
  if (spoken.reply) {
    await ctx.runMutation(internal.api.calls.addLine, {
      callId,
      projectId: fast.projectId,
      threadId: spoken.threadId,
      who: 'them',
      text: spoken.reply,
      ms: Date.now() - fast.startedAt,
      queueMs,
      heardMs,
      firstMs,
    })
  }
}

type Answered = {
  projectId: Id<'projects'>
  threadId: string
  botId?: Id<'bots'>
  from: string
  message: string
  checkIn: boolean
  text: string
  /** The call's record, started with the opening line. */
  callId: Id<'calls'>
  audioUrl: string | null
}

/**
 * Picks up a ringing call reminder: the assistant opens the call by saying
 * the reminder. Null when it already stopped ringing.
 */
const answer = zAuthedAction({
  args: { id: zid('reminders') },
  handler: async (ctx, { id }): Promise<Answered | null> => {
    const call: Omit<Answered, 'text' | 'audioUrl' | 'callId'> | null =
      await ctx.runMutation(internal.api.reminders.pickUp, {
        id,
        userId: ctx.userId,
      })
    if (!call) return null
    const text = call.checkIn
      ? `Hi, it's ${call.from}. ${call.message}`
      : `Hi, it's ${call.from} with your reminder. ${call.message}`
    const callId: Id<'calls'> = await ctx.runMutation(
      internal.api.calls.addLine,
      {
        projectId: call.projectId,
        botId: call.botId,
        threadId: call.threadId,
        who: 'them',
        text,
      },
    )
    // Without audio the call still opens: the line shows, and you can talk.
    const audioUrl = await speak(ctx, ctx.userId, text, call.from).catch(
      (error: unknown) => {
        console.error('opening line not spoken', error)
        return null
      },
    )
    return { ...call, text, callId, audioUrl }
  },
})

export const callsApi = {
  post,
  forget,
  fillerFor,
  keepFiller,
  recordFiller,
  answer,
  startTurn,
  answerTurn,
  heard,
  setTurn,
  isCurrent,
  turnFinished,
}
