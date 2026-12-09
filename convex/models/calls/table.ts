import { vWorkflowId } from '@convex-dev/workflow'
import { literals } from 'convex-helpers/validators'
import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/** Where a phone call is. The last four are how it ended. */
export const phoneStatus = literals(
  'dialing',
  'ringing',
  'answered',
  'ended',
  'busy',
  'no_answer',
  'failed',
)

/** Where an in-app call's current turn is. The last three are how it ended. */
export const turnStatus = literals(
  'hearing',
  'thinking',
  'speaking',
  'done',
  'failed',
  'canceled',
)

/** A voice call with one assistant. It started at `_creationTime`. */
export const callsTable = defineTable({
  projectId: v.id('projects'),
  /** Unset means the project's lead. */
  botId: v.optional(v.id('bots')),
  /** The chat the call's turns land in, once there is one. */
  threadId: v.optional(v.string()),
  endedAt: v.optional(v.number()),
  /**
   * The in-app call's current turn: its live turn's key, the scheduled job
   * answering it, and where it is. A new turn cancels this one, so only one
   * ever runs.
   */
  turn: v.optional(
    v.object({
      key: v.string(),
      job: v.optional(v.id('_scheduled_functions')),
      /** Turns from before they were scheduled directly ran in a workflow. */
      workflowId: v.optional(vWorkflowId),
      status: turnStatus,
      note: v.optional(v.string()),
    }),
  ),
  /** Set on a phone call an assistant placed through Photon. On its lines, `you` is the person called. */
  phone: v.optional(
    v.object({
      to: v.string(),
      status: phoneStatus,
      /** Who asked for the call, and what it was for. The assistant that placed it is the call's `botId` (unset for the lead). */
      askedBy: v.optional(v.id('users')),
      about: v.optional(v.string()),
      /** Why it failed, or how it ended. */
      note: v.optional(v.string()),
      /** Audio packets that came back. 0 on an answered call means their side never reached us. */
      heard: v.optional(v.number()),
      /** Both sides of the call, mixed, as an 8 kHz WAV. */
      recording: v.optional(v.id('_storage')),
      /** You pressed Hang up. The call action checks every 2 seconds. */
      hangUp: v.optional(v.boolean()),
    }),
  ),
})
  .index('by_project_and_bot', ['projectId', 'botId'])
  // So the daily file sweep never deletes a call's recording.
  .index('by_recording', ['phone.recording'])

/** One thing said on a call, in order. */
export const callLinesTable = defineTable({
  callId: v.id('calls'),
  who: literals('you', 'them'),
  text: v.string(),
  /** For a reply: how long it took, from hearing you to the reply being ready to play. */
  ms: v.optional(v.number()),
  /** For a reply: how long its turn waited before it started running. */
  queueMs: v.optional(v.number()),
  /** For a reply: how long until its first words were ready to play. */
  firstMs: v.optional(v.number()),
  /** For a reply: how long until what you said was transcribed, and until the reply's first text. */
  heardMs: v.optional(v.number()),
  textMs: v.optional(v.number()),
  /** For a reply: when the live audio model's first audio came, whether or not it played. */
  liveFirstMs: v.optional(v.number()),
  /** For a reply: when it was decided who answers, the live audio model or the assistant. */
  routedMs: v.optional(v.number()),
  /** For what you said on an in-app call: its turn's key, so the browser can add `saidToSoundMs`. */
  turnKey: v.optional(v.string()),
  /** For what you said on an in-app call: from your last word to the reply's first sound, timed by the browser. */
  saidToSoundMs: v.optional(v.number()),
  /** For a reply: you talked over it before it finished. */
  cutOff: v.optional(v.boolean()),
}).index('by_call', ['callId'])

/**
 * Short lines voiced once and kept, like the "One moment." a call says while
 * a reply is on its way, so it plays at once. One per voice and text. The
 * file sweep and `forgetLive` leave these files alone.
 */
export const fillersTable = defineTable({
  /** The speech model's voice. */
  voice: v.string(),
  text: v.string(),
  storageId: v.id('_storage'),
})
  .index('by_voice_and_text', ['voice', 'text'])
  .index('by_storageId', ['storageId'])

/**
 * A call turn while it happens: what you said, then the reply's pieces as
 * each is voiced, so the browser can play them as they come. Deleted after
 * 10 minutes, with the audio.
 */
export const liveTurnsTable = defineTable({
  userId: v.id('users'),
  /** Made by the browser, so it can watch the turn before it starts. */
  key: v.string(),
  heard: v.optional(v.string()),
  pieces: v.array(
    v.object({
      text: v.string(),
      /** A file's URL, or the audio itself as a `data:` URL. */
      url: v.string(),
      /** Unset when the audio is in `url`. */
      storageId: v.optional(v.id('_storage')),
    }),
  ),
  done: v.boolean(),
  /** The gateway model answering, set with the reply's first piece, so the call can show it. */
  model: v.optional(v.string()),
  /** Why the turn failed, for the browser to show. */
  error: v.optional(v.string()),
  /** The reply ends the call: the browser hangs up once it has played. */
  hangUp: v.optional(v.boolean()),
}).index('by_key', ['key'])
