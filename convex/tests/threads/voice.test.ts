import agentTest from '@convex-dev/agent/test'
import workflowTest from '@convex-dev/workflow/test'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api } from '../../_generated/api'
import schema from '../../schema'
import { modules, signedInAs } from '../../test.setup'
import type { FunctionArgs } from 'convex/server'
import type * as Ai from 'ai'
import type * as Server from 'convex/server'

vi.mock('../../lib/budget', () => import('../../test.budget'))
vi.mock('../../lib/ai', () => ({
  transcriptionModel: {},
  speechModel: {},
}))

const heard = vi.hoisted(() => ({ text: 'What is the capital of France?' }))
vi.mock('ai', async (original) => ({
  ...(await original<typeof Ai>()),
  transcribe: vi.fn(() =>
    Promise.resolve({ text: heard.text, providerMetadata: {} }),
  ),
}))

vi.mock('convex/server', async (original) => ({
  ...(await original<typeof Server>()),
  getServiceToken: () => Promise.resolve('token'),
}))

/** The gateway answering "Paris it is." in two audio chunks. */
const gateway = () => {
  const pcm = (n: number) => btoa(String.fromCharCode(...new Array(n).fill(1)))
  const events = [
    {
      choices: [
        { delta: { audio: { transcript: 'Paris ', data: pcm(40_000) } } },
      ],
    },
    {
      choices: [
        { delta: { audio: { transcript: 'it is.', data: pcm(40_000) } } },
      ],
    },
    {
      choices: [],
      usage: { prompt_tokens: 70, completion_tokens: 50, cost: 0.0002 },
    },
  ]
  return new Response(
    `${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')}data: [DONE]\n\n`,
  )
}

beforeEach(() => {
  heard.text = 'What is the capital of France?'
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(gateway())),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
})

type TalkArgs = Omit<
  FunctionArgs<typeof api.api.calls.startTurn>,
  'liveKey'
> & { liveKey?: string }

const setup = async () => {
  const t = convexTest(schema, modules)
  agentTest.register(t)
  workflowTest.register(t)
  const [ada, bob] = await t.run(async (ctx) => [
    await ctx.db.insert('users', { name: 'Ada' }),
    await ctx.db.insert('users', { name: 'Bob' }),
  ])
  const asAda = await signedInAs(t, ada)
  const projectId = await asAda.mutation(api.api.projects.save, {
    name: 'Matilda',
    brief: '',
    guidelines: '',
  })
  /**
   * One call turn, as the browser starts it, run to the end: the turn's
   * workflow runs on real timers, so the 10-minute cleanups never fire here.
   */
  const talk = async (
    as: typeof asAda,
    { liveKey = crypto.randomUUID(), ...turn }: TalkArgs,
  ) => {
    const started = await as.mutation(api.api.calls.startTurn, {
      ...turn,
      liveKey,
    })
    for (let i = 0; i < 300; i++) {
      await t.finishInProgressScheduledFunctions()
      const call = await t.run((ctx) => ctx.db.get('calls', started.callId))
      if (call?.turn?.key !== liveKey) break
      if (!['hearing', 'thinking', 'speaking'].includes(call.turn.status)) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    return { ...started, liveKey }
  }
  const clip = () =>
    t.run((ctx) => ctx.storage.store(new Blob(['RIFF'], { type: 'audio/wav' })))
  const messages = async (threadId: string) =>
    (
      await asAda.query(api.api.chat.listMessages, {
        threadId,
        paginationOpts: { numItems: 10, cursor: null },
      })
    ).page
  return {
    t,
    asAda,
    asBob: await signedInAs(t, bob),
    projectId,
    clip,
    messages,
    talk,
  }
}

test('a Fast voice call turn answers in pieces and saves to the chat and the call', async () => {
  const { asAda, projectId, clip, messages, talk } = await setup()
  const liveKey = 'fast-voice-turn-1'
  const result = await talk(asAda, {
    projectId,
    storageId: await clip(),
    liveKey,
    fast: true,
  })
  // The first piece goes out after 0.6 seconds of audio, the rest at the end.
  expect(await asAda.query(api.api.calls.live, { key: liveKey })).toMatchObject(
    {
      heard: 'What is the capital of France?',
      done: true,
      model: 'openai/gpt-audio-mini',
      pieces: [
        { text: 'Paris ', url: expect.any(String) },
        { text: 'it is.', url: expect.any(String) },
      ],
    },
  )
  expect((await messages(result.threadId)).map((m) => m.text).sort()).toEqual([
    'Paris it is.',
    'What is the capital of France?',
  ])
})

test('a silent Fast voice turn gets no answer and saves nothing', async () => {
  heard.text = ''
  const { asAda, projectId, clip, messages, talk } = await setup()
  const result = await talk(asAda, {
    projectId,
    storageId: await clip(),
    liveKey: 'fast-voice-turn-2',
    fast: true,
  })
  expect(await messages(result.threadId)).toEqual([])
})
