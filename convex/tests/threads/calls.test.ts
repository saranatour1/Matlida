import agentTest from '@convex-dev/agent/test'
import workflowTest from '@convex-dev/workflow/test'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { generateSpeech, transcribe } from 'ai'
import { languageModel } from '../../lib/ai'
import { VOICES } from '../../lib/models'
import { api, internal } from '../../_generated/api'
import schema from '../../schema'
import { modules, signedInAs } from '../../test.setup'
import { needsNoTools } from '../../lib/decide'
import type { FunctionArgs } from 'convex/server'
import type * as Ai from 'ai'
import type * as Decide from '../../lib/decide'
import type * as Server from 'convex/server'
import type { Id } from '../../lib/ctx'

vi.mock('../../lib/budget', () => import('../../test.budget'))
vi.mock('../../lib/ai', async () => {
  const { mockModel } = await import('@convex-dev/agent')
  return {
    languageModel: mockModel({
      content: [{ type: 'text', text: 'Sure, talk soon. Bye for now.' }],
    }),
    transcriptionModel: {},
    speechModel: {},
    decisionModel: {},
    callDecisionModel: {},
  }
})

const heard = vi.hoisted(() => ({ text: 'Hello Matilda' }))
const decisions = vi.hoisted(() => ({ over: 0, quick: 0 }))
vi.mock('../../lib/decide', async (original) => ({
  ...(await original<typeof Decide>()),
  callIsOver: vi.fn(() => Promise.resolve({ over: decisions.over, cost: 0 })),
  needsNoTools: vi.fn(() =>
    Promise.resolve({ quick: decisions.quick, cost: 0 }),
  ),
}))
vi.mock('ai', async (original) => ({
  ...(await original<typeof Ai>()),
  transcribe: vi.fn(() =>
    Promise.resolve({ text: heard.text, providerMetadata: {} }),
  ),
  generateSpeech: vi.fn(() =>
    Promise.resolve({
      audio: { uint8Array: new Uint8Array([1, 2, 3]), mediaType: 'audio/mpeg' },
    }),
  ),
}))

vi.mock('convex/server', async (original) => ({
  ...(await original<typeof Server>()),
  getServiceToken: () => Promise.resolve('token'),
}))

/** The live answer from the gateway: "Paris it is." in two audio chunks. */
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
   * One call turn, as the browser starts it, run to the end: it runs on
   * real timers, so the 10-minute cleanups never fire here.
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
    t.run((ctx) =>
      ctx.storage.store(new Blob(['voice'], { type: 'audio/webm' })),
    )
  return {
    t,
    asAda,
    asBob: await signedInAs(t, bob),
    projectId,
    clip,
    talk,
  }
}

test('a call turn saves what you said and the reply, and returns it spoken', async () => {
  heard.text = 'Hello Matilda'
  vi.mocked(generateSpeech).mockClear()
  const { t, asAda, asBob, projectId, clip, talk } = await setup()
  const storageId = await clip()

  const liveKey = 'live-turn-key-1'
  const result = await talk(asAda, {
    liveKey,
    projectId,
    storageId,
  })

  const lines = await asAda.query(api.api.calls.transcript, {
    id: result.callId,
  })
  expect(lines.map((l) => [l.who, l.text])).toEqual([
    ['you', 'Hello Matilda'],
    ['them', 'Sure, talk soon. Bye for now.'],
  ])
  // The call says how its turn went.
  expect(
    await t.run((ctx) => ctx.db.get('calls', result.callId)),
  ).toMatchObject({ turn: { key: liveKey, status: 'done' } })
  // Spoken a sentence at a time, in order, into the live turn the browser watches.
  expect(await asAda.query(api.api.calls.live, { key: liveKey })).toMatchObject(
    {
      heard: 'Hello Matilda',
      done: true,
      pieces: [
        // The first piece's audio is in the live turn itself, the rest in file storage.
        { text: 'Sure, talk soon.', url: 'data:audio/mpeg;base64,AQID' },
        {
          text: 'Bye for now.',
          url: expect.any(String),
          storageId: expect.any(String),
        },
      ],
    },
  )
  expect(
    (await asAda.query(api.api.calls.live, { key: liveKey }))?.pieces[0],
  ).not.toHaveProperty('storageId')
  // The call's first turn also voices its "One moment." ahead, once.
  const spoken = vi.mocked(generateSpeech).mock.calls.map(([o]) => o.text)
  expect(spoken.filter((text) => text !== 'One moment.')).toEqual([
    'Sure, talk soon.',
    'Bye for now.',
  ])
  expect(spoken.filter((text) => text === 'One moment.')).toHaveLength(1)
  expect(await asBob.query(api.api.calls.live, { key: liveKey })).toBeNull()
  expect(await t.run((ctx) => ctx.storage.get(storageId))).toBeNull()
  const { page } = await asAda.query(api.api.chat.listMessages, {
    threadId: result.threadId,
    paginationOpts: { numItems: 10, cursor: null },
  })
  expect(page.map((m) => m.text).sort()).toEqual([
    'Hello Matilda',
    'Sure, talk soon. Bye for now.',
  ])
})

test('a first piece slow to voice is voiced again, and the first answer plays', async () => {
  vi.mocked(generateSpeech).mockClear()
  const speak = vi.mocked(generateSpeech).getMockImplementation()
  let tries = 0
  // The first try at the first piece never answers; the second, 1 s later, does.
  vi.mocked(generateSpeech).mockImplementation((options) =>
    options.text === 'Sure, talk soon.' && tries++ === 0
      ? new Promise(() => undefined)
      : speak!(options),
  )
  const { asAda, projectId, clip, talk } = await setup()
  const result = await talk(asAda, { projectId, storageId: await clip() })
  const spoken = vi.mocked(generateSpeech).mock.calls.map(([o]) => o.text)
  expect(spoken.filter((text) => text === 'Sure, talk soon.')).toHaveLength(2)
  expect(
    await asAda.query(api.api.calls.live, { key: result.liveKey }),
  ).toMatchObject({ done: true, pieces: [{ text: 'Sure, talk soon.' }, {}] })
  vi.mocked(generateSpeech).mockImplementation(speak!)
})

test('a clip slow to transcribe is sent again, and the first answer is used', async () => {
  heard.text = 'Hello again'
  vi.mocked(transcribe).mockClear()
  // The first try never answers; the second, 1.5 s later, does.
  vi.mocked(transcribe).mockImplementationOnce(
    () => new Promise(() => undefined),
  )
  const { asAda, projectId, clip, talk } = await setup()
  const result = await talk(asAda, { projectId, storageId: await clip() })
  expect(vi.mocked(transcribe)).toHaveBeenCalledTimes(2)
  expect(
    await asAda.query(api.api.calls.live, { key: result.liveKey }),
  ).toMatchObject({ heard: 'Hello again', done: true })
})

test('a turn records how long hearing, the first text and the first words took', async () => {
  heard.text = 'Hello Matilda'
  decisions.over = 0
  const { asAda, projectId, clip, talk } = await setup()
  const result = await talk(asAda, { projectId, storageId: await clip() })
  const [, reply] = await asAda.query(api.api.calls.transcript, {
    id: result.callId,
  })
  expect(reply).toMatchObject({
    who: 'them',
    heardMs: expect.any(Number),
    textMs: expect.any(Number),
    firstMs: expect.any(Number),
    ms: expect.any(Number),
  })
  const { heardMs = 0, textMs = 0, firstMs = 0, ms = 0 } = reply
  expect(heardMs).toBeLessThanOrEqual(textMs)
  expect(textMs).toBeLessThanOrEqual(firstMs)
  expect(firstMs).toBeLessThanOrEqual(ms)
})

test('when the call is judged done, she says goodbye and the call hangs up after it', async () => {
  heard.text = "That's all, thanks"
  decisions.over = 0.9
  vi.mocked(generateSpeech).mockClear()
  const { t, asAda, projectId, clip, talk } = await setup()
  const result = await talk(asAda, { projectId, storageId: await clip() })
  decisions.over = 0

  expect(
    await asAda.query(api.api.calls.live, { key: result.liveKey }),
  ).toMatchObject({
    done: true,
    hangUp: true,
    pieces: [
      { text: 'Sure, talk soon.' },
      { text: 'Bye for now.' },
      { text: 'Talk soon. Goodbye.' },
    ],
  })
  const lines = await asAda.query(api.api.calls.transcript, {
    id: result.callId,
  })
  expect(lines.at(-1)?.text).toBe(
    'Sure, talk soon. Bye for now. Talk soon. Goodbye.',
  )
  expect(
    await t.run((ctx) =>
      ctx.db
        .query('judgments')
        .withIndex('by_kind', (q) => q.eq('kind', 'hang_up'))
        .take(10),
    ),
  ).toMatchObject([
    {
      kind: 'hang_up',
      model: 'openai/gpt-6-luna-decisions',
      scores: { over: 0.9 },
      outcome: 'hung_up',
    },
  ])
})

test('the call goes on while it isn’t judged done', async () => {
  heard.text = 'What else is on today?'
  decisions.over = 0.2
  const { t, asAda, projectId, clip, talk } = await setup()
  const result = await talk(asAda, { projectId, storageId: await clip() })
  decisions.over = 0

  const live = await asAda.query(api.api.calls.live, { key: result.liveKey })
  expect(live?.hangUp).toBeUndefined()
  expect(live?.pieces.map((p) => p.text)).toEqual([
    'Sure, talk soon.',
    'Bye for now.',
  ])
  expect(
    await t.run((ctx) =>
      ctx.db
        .query('judgments')
        .withIndex('by_kind', (q) => q.eq('kind', 'hang_up'))
        .take(10),
    ),
  ).toMatchObject([{ kind: 'hang_up', outcome: 'kept_talking' }])
})

test('what needs no tools gets the live answer, and the rest goes to the assistant', async () => {
  const { t, asAda, projectId, clip, talk } = await setup()
  heard.text = 'What is the capital of France?'
  decisions.quick = 0.95
  const small = await talk(asAda, { projectId, storageId: await clip() })
  heard.text = 'What is on my calendar tomorrow?'
  decisions.quick = 0.3
  const big = await talk(asAda, {
    projectId,
    storageId: await clip(),
    callId: small.callId,
  })
  decisions.quick = 0

  expect(
    await t.run((ctx) =>
      ctx.db
        .query('judgments')
        .withIndex('by_kind', (q) => q.eq('kind', 'voice_route'))
        .take(10),
    ),
  ).toMatchObject([
    { scores: { quick: 0.95 }, outcome: 'quick' },
    { scores: { quick: 0.3 }, outcome: 'assistant' },
  ])
  // The live answer plays in pieces: the first after 0.6 seconds of audio, the rest at the end.
  expect(
    await asAda.query(api.api.calls.live, { key: small.liveKey }),
  ).toMatchObject({
    heard: 'What is the capital of France?',
    done: true,
    model: 'openai/gpt-audio-mini',
    pieces: [
      { text: 'Paris ', url: expect.stringMatching(/^data:audio\/wav/) },
      { text: 'it is.', url: expect.any(String) },
    ],
  })
  expect(
    await asAda.query(api.api.calls.live, { key: big.liveKey }),
  ).toMatchObject({ model: 'anthropic/claude-sonnet-5' })
  const lines = await asAda.query(api.api.calls.transcript, {
    id: small.callId,
  })
  expect(lines.map((l) => [l.who, l.text])).toEqual([
    ['you', 'What is the capital of France?'],
    ['them', 'Paris it is.'],
    ['you', 'What is on my calendar tomorrow?'],
    ['them', 'Sure, talk soon. Bye for now.'],
  ])
  const { page } = await asAda.query(api.api.chat.listMessages, {
    threadId: small.threadId,
    paginationOpts: { numItems: 10, cursor: null },
  })
  expect(page.map((m) => m.text)).toEqual(lines.map((l) => l.text))
  const usage = await t.run((ctx) =>
    ctx.db
      .query('usage')
      .withIndex('by_thread', (q) => q.eq('threadId', small.threadId))
      .take(50),
  )
  expect(usage.filter((u) => u.kind === 'reply').map((u) => u.model)).toEqual([
    'anthropic/claude-sonnet-5',
  ])
  expect(usage).toContainEqual(
    expect.objectContaining({ kind: 'voice', label: 'Matilda (audio chat)' }),
  )
})

test('a live answer that fails before it plays goes to the assistant', async () => {
  const { asAda, projectId, clip, talk } = await setup()
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response('down', { status: 502 }))),
  )
  decisions.quick = 0.95
  const turn = await talk(asAda, { projectId, storageId: await clip() })
  decisions.quick = 0

  expect(
    await asAda.query(api.api.calls.live, { key: turn.liveKey }),
  ).toMatchObject({ done: true, model: 'anthropic/claude-sonnet-5' })
  expect(
    (await asAda.query(api.api.calls.transcript, { id: turn.callId })).at(-1),
  ).toMatchObject({ who: 'them', text: 'Sure, talk soon. Bye for now.' })
})

test('a slow routing answer goes to the assistant, and is kept as too slow', async () => {
  const { t, asAda, projectId, clip, talk } = await setup()
  heard.text = 'How are you?'
  vi.mocked(needsNoTools).mockImplementationOnce(
    () =>
      new Promise((resolve) =>
        setTimeout(() => resolve({ quick: 0.99, cost: 0 }), 1500),
      ),
  )
  const turn = await talk(asAda, { projectId, storageId: await clip() })

  expect(
    await t.run((ctx) =>
      ctx.db
        .query('judgments')
        .withIndex('by_kind', (q) => q.eq('kind', 'voice_route'))
        .take(10),
    ),
  ).toMatchObject([{ scores: { quick: 0.99 }, outcome: 'too_slow' }])
  const usage = await t.run((ctx) =>
    ctx.db
      .query('usage')
      .withIndex('by_thread', (q) => q.eq('threadId', turn.threadId))
      .take(50),
  )
  expect(usage.filter((u) => u.kind === 'reply').map((u) => u.model)).toEqual([
    'anthropic/claude-sonnet-5',
  ])
  const { page } = await asAda.query(api.api.chat.listMessages, {
    threadId: turn.threadId,
    paginationOpts: { numItems: 10, cursor: null },
  })
  expect(page.filter((m) => m.role === 'assistant')).toHaveLength(1)
  const lines = await asAda.query(api.api.calls.transcript, {
    id: turn.callId,
  })
  expect(lines.at(-1)).toMatchObject({
    who: 'them',
    queueMs: expect.any(Number),
  })
})

test('silence gets no reply', async () => {
  heard.text = ''
  const { asAda, projectId, clip, talk } = await setup()

  const result = await talk(asAda, { projectId, storageId: await clip() })

  expect(
    await asAda.query(api.api.calls.live, { key: result.liveKey }),
  ).toMatchObject({ heard: '', done: true, pieces: [] })
  expect(
    await asAda.query(api.api.calls.transcript, { id: result.callId }),
  ).toEqual([])
  const { page } = await asAda.query(api.api.chat.listMessages, {
    threadId: result.threadId,
    paginationOpts: { numItems: 10, cursor: null },
  })
  expect(page).toEqual([])
})

test('a turn that fails closes its live turn and says so on the call', async () => {
  vi.mocked(transcribe).mockRejectedValueOnce(new Error('gateway down'))
  const { t, asAda, projectId, clip, talk } = await setup()
  const result = await talk(asAda, { projectId, storageId: await clip() })
  expect(
    await asAda.query(api.api.calls.live, { key: result.liveKey }),
  ).toMatchObject({
    done: true,
    error: "Couldn't reach the assistant. Try again.",
  })
  expect(
    await t.run((ctx) => ctx.db.get('calls', result.callId)),
  ).toMatchObject({ turn: { status: 'failed', note: 'gateway down' } })
  // Its time running out later changes nothing.
  await t.mutation(internal.api.calls.turnFinished, {
    callId: result.callId,
    liveKey: result.liveKey,
    error: 'The reply took too long.',
  })
  expect(
    await t.run((ctx) => ctx.db.get('calls', result.callId)),
  ).toMatchObject({ turn: { status: 'failed', note: 'gateway down' } })
})

test('a new turn cancels one still running, so only one is ever answered', async () => {
  heard.text = 'First thought'
  const { t, asAda, projectId, clip, talk } = await setup()
  const first = await asAda.mutation(api.api.calls.startTurn, {
    projectId,
    storageId: await clip(),
    liveKey: 'turn-that-gets-cut-off',
  })
  heard.text = 'Second thought'
  const second = await talk(asAda, {
    projectId,
    storageId: await clip(),
    callId: first.callId,
  })
  expect(second.callId).toBe(first.callId)
  expect(await t.run((ctx) => ctx.db.get('calls', first.callId))).toMatchObject(
    { turn: { key: second.liveKey, status: 'done' } },
  )
  // The first turn's live turn is closed, and only the second was answered.
  expect(
    await asAda.query(api.api.calls.live, { key: 'turn-that-gets-cut-off' }),
  ).toMatchObject({ done: true })
  const lines = await asAda.query(api.api.calls.transcript, {
    id: first.callId,
  })
  expect(lines.filter((l) => l.who === 'them')).toHaveLength(1)
  expect(lines.at(-2)).toMatchObject({ who: 'you', text: 'Second thought' })
})

test("you can't call into someone else's workspace", async () => {
  heard.text = 'Let me in'
  const { asBob, projectId, clip, talk } = await setup()

  await expect(
    talk(asBob, {
      liveKey: crypto.randomUUID(),
      projectId,
      storageId: await clip(),
    }),
  ).rejects.toThrow('Project not found.')
})

const chatWithReminder = async (
  t: Awaited<ReturnType<typeof setup>>['t'],
  projectId: Id<'projects'>,
) => {
  return await t.mutation(internal.api.threads.startMain, { projectId })
}

test('a call reminder rings, then counts as missed and lands in the chat', async () => {
  vi.useFakeTimers()
  const { t, asAda, projectId } = await setup()
  const threadId = await chatWithReminder(t, projectId)
  await t.mutation(internal.api.reminders.schedule, {
    projectId,
    threadId,
    from: 'Matilda',
    message: 'Stretch',
    dueAt: Date.now() + 60_000,
    via: 'call',
  })

  vi.advanceTimersByTime(60_000)
  await t.finishInProgressScheduledFunctions()
  expect(await asAda.query(api.api.reminders.ringing, {})).toMatchObject([
    { from: 'Matilda', threadId },
  ])

  vi.advanceTimersByTime(30_000)
  await t.finishInProgressScheduledFunctions()
  vi.useRealTimers()
  expect(await asAda.query(api.api.reminders.ringing, {})).toEqual([])
  const [reminder] = await t.run((ctx) => ctx.db.query('reminders').take(1))
  expect(reminder).toMatchObject({
    status: 'sent',
    note: 'You missed the call.',
  })
})

test('answering a ringing reminder opens with it spoken, once, and only for you', async () => {
  const { t, asAda, asBob, projectId } = await setup()
  const threadId = await chatWithReminder(t, projectId)
  const id = await t.run((ctx) =>
    ctx.db.insert('reminders', {
      projectId,
      threadId,
      from: 'Matilda',
      message: 'Stretch',
      dueAt: Date.now(),
      via: 'call',
      status: 'ringing',
    }),
  )

  await expect(asBob.action(api.api.calls.answer, { id })).rejects.toThrow(
    'Project not found.',
  )
  const call = await asAda.action(api.api.calls.answer, { id })

  expect(call).toMatchObject({
    projectId,
    threadId,
    text: "Hi, it's Matilda with your reminder. Stretch",
    audioUrl: expect.any(String),
  })
  expect(await t.run((ctx) => ctx.db.get('reminders', id))).toMatchObject({
    status: 'sent',
    note: 'You picked up.',
  })
  expect(await asAda.action(api.api.calls.answer, { id })).toBeNull()
})

test('a ring whose opening line can’t be spoken still answers, with the line and no audio', async () => {
  const { t, asAda, projectId } = await setup()
  const threadId = await chatWithReminder(t, projectId)
  const id = await t.run((ctx) =>
    ctx.db.insert('reminders', {
      projectId,
      threadId,
      from: 'Matilda',
      message: 'Stretch',
      dueAt: Date.now(),
      via: 'call',
      status: 'ringing',
    }),
  )
  vi.mocked(generateSpeech).mockRejectedValueOnce(
    new DOMException('The operation timed out.', 'TimeoutError'),
  )

  expect(await asAda.action(api.api.calls.answer, { id })).toMatchObject({
    text: "Hi, it's Matilda with your reminder. Stretch",
    audioUrl: null,
  })
  expect(
    vi.mocked(generateSpeech).mock.lastCall?.[0].abortSignal,
  ).toBeInstanceOf(AbortSignal)
})

test('a call keeps every line from its first turn, for you only', async () => {
  heard.text = 'Hello Matilda'
  const { t, asAda, asBob, projectId, clip, talk } = await setup()

  const first = await talk(asAda, {
    liveKey: crypto.randomUUID(),
    projectId,
    storageId: await clip(),
  })
  heard.text = 'And again'
  const second = await talk(asAda, {
    liveKey: crypto.randomUUID(),
    projectId,
    storageId: await clip(),
    callId: first.callId,
  })
  const callId = first.callId
  if (!callId) throw new Error('The first turn should start a call.')
  expect(second.callId).toBe(callId)

  const lines = await asAda.query(api.api.calls.transcript, { id: callId })
  expect(lines.map((l) => [l.who, l.text])).toEqual([
    ['you', 'Hello Matilda'],
    ['them', 'Sure, talk soon. Bye for now.'],
    ['you', 'And again'],
    ['them', 'Sure, talk soon. Bye for now.'],
  ])
  expect(lines[1]?.ms).toEqual(expect.any(Number))
  // Never hung up (a closed tab): it still ends at its last line.
  expect(await asAda.query(api.api.calls.history, { projectId })).toMatchObject(
    [
      {
        _id: callId,
        threadId: first.threadId,
        firstLine: 'Hello Matilda',
        endedAt: lines[3]?._creationTime,
      },
    ],
  )
  const text = await t.query(internal.api.calls.dump, {})
  expect(text).toContain('Call with Matilda')
  expect(text).toMatch(/\] You: Hello Matilda/)
  expect(text).toMatch(
    /\] Matilda, started in \d+\.\d s, heard in \d+\.\d s, first text in \d+\.\d s, first words in \d+\.\d s, all of it in \d+\.\d s: Sure, talk soon\./,
  )

  await expect(
    asBob.query(api.api.calls.transcript, { id: callId }),
  ).rejects.toThrow('Project not found.')
  const bobsProject = await asBob.mutation(api.api.projects.save, {
    name: 'Bob',
    brief: '',
    guidelines: '',
  })
  await expect(
    talk(asBob, {
      liveKey: crypto.randomUUID(),
      projectId: bobsProject,
      storageId: await clip(),
      callId,
    }),
  ).rejects.toThrow(/not found/)
})

test('answering a ring starts the call with its opening line', async () => {
  const { t, asAda, projectId } = await setup()
  const threadId = await chatWithReminder(t, projectId)
  const id = await t.run((ctx) =>
    ctx.db.insert('reminders', {
      projectId,
      threadId,
      from: 'Matilda',
      message: 'Stretch',
      dueAt: Date.now(),
      via: 'call',
      status: 'ringing',
    }),
  )
  const answered = await asAda.action(api.api.calls.answer, { id })
  if (!answered) throw new Error('The ring should be answered.')
  expect(
    (await asAda.query(api.api.calls.transcript, { id: answered.callId })).map(
      (l) => [l.who, l.text],
    ),
  ).toEqual([['them', "Hi, it's Matilda with your reminder. Stretch"]])
})

test('talking over a reply marks it cut off in the call history', async () => {
  heard.text = 'Tell me a long story'
  const { t, asAda, projectId, clip, talk } = await setup()
  const first = await talk(asAda, {
    liveKey: crypto.randomUUID(),
    projectId,
    storageId: await clip(),
  })
  const asked = (languageModel as unknown as { doStreamCalls: Array<unknown> })
    .doStreamCalls
  const before = asked.length
  heard.text = 'Actually, stop'
  await talk(asAda, {
    liveKey: crypto.randomUUID(),
    projectId,
    storageId: await clip(),
    callId: first.callId,
    interrupted: true,
  })
  const lines = await asAda.query(api.api.calls.transcript, {
    id: first.callId ?? ('' as Id<'calls'>),
  })
  expect(lines.map((l) => [l.who, l.cutOff ?? false])).toEqual([
    ['you', false],
    ['them', true],
    ['you', false],
    ['them', false],
  ])
  expect(await t.query(internal.api.calls.dump, {})).toContain(
    'Sure, talk soon. Bye for now. (you cut in)',
  )
  const prompts = asked.map((call) => JSON.stringify(call))
  // The second turn's quick answer and the assistant's both hear it; the first's didn't.
  for (const prompt of prompts.slice(before)) {
    expect(prompt).toContain('talked over your last reply')
  }
  expect(prompts.at(before - 1)).not.toContain('talked over your last reply')
})

test('the call settings reach the models: the voice spoken in, and the language heard', async () => {
  const { t, asAda, projectId, clip, talk } = await setup()
  const storageId = await clip()
  await talk(asAda, {
    projectId,
    storageId,
    liveKey: 'live-turn-key-2',
    voice: 'bm_george',
    language: 'fr',
  })
  expect(vi.mocked(generateSpeech).mock.calls[0]?.[0]).toMatchObject({
    voice: 'bm_george',
  })
  expect(vi.mocked(transcribe).mock.calls.at(-1)?.[0]).toMatchObject({
    providerOptions: { convexGateway: { language: 'fr' } },
  })
  const asked = (languageModel as unknown as { doStreamCalls: Array<unknown> })
    .doStreamCalls
  expect(JSON.stringify(asked)).toContain('Speak French.')
  expect(await t.run((ctx) => ctx.storage.get(storageId))).toBeNull()
})

test('"One moment." is voiced once per voice, and no cleanup deletes it', async () => {
  vi.mocked(generateSpeech).mockClear()
  const { t } = await setup()
  const userId = await t.run((ctx) => ctx.db.insert('users', { name: 'Cy' }))
  const voice = VOICES[0]
  await t.action(internal.api.calls.recordFiller, { userId, voice })
  await t.action(internal.api.calls.recordFiller, { userId, voice })
  expect(vi.mocked(generateSpeech).mock.calls.map(([o]) => o.text)).toEqual([
    'One moment.',
  ])
  const kept = await t.query(internal.api.calls.fillerFor, {
    voice,
    text: 'One moment.',
  })
  if (!kept) throw new Error('The filler was not kept.')
  const exists = () =>
    t.run(async (ctx) => (await ctx.storage.get(kept.storageId)) !== null)

  // Played in a turn, then that turn's audio is forgotten.
  await t.mutation(internal.api.calls.updateLive, {
    key: 'filler-turn-1',
    userId,
    piece: { text: 'One moment.', ...kept },
    done: true,
  })
  await t.mutation(internal.api.calls.forgetLive, { key: 'filler-turn-1' })
  expect(await exists()).toBe(true)

  // An hour and a half on, the sweep of audio nothing points to passes it by.
  // convex-test doesn't record a stored blob's type, so it's set by hand.
  await t.run((ctx) =>
    ctx.db.patch(
      '_storage' as never,
      kept.storageId as never,
      { contentType: 'audio/mpeg' } as never,
    ),
  )
  vi.useFakeTimers({ now: Date.now() + 90 * 60_000, toFake: ['Date'] })
  try {
    await t.mutation(internal.api.commands.sweepFiles, {})
  } finally {
    vi.useRealTimers()
  }
  expect(await exists()).toBe(true)
})
