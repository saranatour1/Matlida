import { convexTest } from 'convex-test'
import { afterEach, expect, test, vi } from 'vitest'
import { api, internal } from '../../_generated/api'
import schema from '../../schema'
import { modules, signedInAs } from '../../test.setup'
import type * as Ai from 'ai'

vi.mock('../../lib/budget', () => import('../../test.budget'))
const made = vi.hoisted(() => ({
  fail: false,
  async: true,
  checks: 0,
  started: [] as Array<string>,
}))
const clip = {
  type: 'base64' as const,
  data: btoa('mp4'),
  mediaType: 'video/mp4',
}
vi.mock('../../lib/ai', () => ({
  videoModel: (id: string) => ({
    modelId: id,
    // Working on the first check, done on the second.
    getStatus: () =>
      Promise.resolve(
        made.fail
          ? { status: 'error', error: 'The prompt was blocked.' }
          : { status: ++made.checks < 2 ? 'pending' : 'completed' },
      ),
    download: () =>
      Promise.resolve({
        videos: [clip],
        providerMetadata: { convexGateway: { cost: 0.8 } },
      }),
  }),
}))
vi.mock('ai', async (original) => ({
  ...(await original<typeof Ai>()),
  experimental_startVideo: vi.fn(({ model }: { model: { modelId: string } }) => {
    made.started.push(model.modelId)
    return made.async
      ? Promise.resolve({ operation: 'op-1' })
      : Promise.reject(
          new Error('Asynchronous video generation is not configured.'),
        )
  }),
  experimental_generateVideo: vi.fn(() =>
    Promise.resolve({
      video: { uint8Array: new Uint8Array([1, 2, 3]), mediaType: 'video/mp4' },
      providerMetadata: { convexGateway: { cost: 0.5 } },
    }),
  ),
}))

afterEach(() => {
  Object.assign(made, { fail: false, async: true, checks: 0, started: [] })
  vi.useRealTimers()
})

const setup = async () => {
  vi.useFakeTimers()
  const t = convexTest(schema, modules)
  const [ada, bob] = await t.run(async (ctx) => [
    await ctx.db.insert('users', {}),
    await ctx.db.insert('users', {}),
  ])
  const asAda = await signedInAs(t, ada)
  const projectId = await asAda.mutation(api.api.projects.save, {
    name: 'Matilda',
    brief: '',
    guidelines: '',
  })
  const start = () =>
    t.mutation(internal.api.videos.start, {
      projectId,
      threadId: 'thread-1',
      prompt: 'A fox in the snow',
      shape: 'wide',
      model: 'google/veo-3.1',
    })
  // Ten seconds at a time: time also moves on while an action runs, so this
  // leaves the start and both checks long before the 20-minute give-up.
  const run = () =>
    t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10_000), 200)
  return { t, asAda, asBob: await signedInAs(t, bob), start, run }
}

test('a video works in the background, then lands in storage for its owner only', async () => {
  const { t, asAda, asBob, start, run } = await setup()
  const id = await start()
  expect(await asAda.query(api.api.videos.get, { id })).toMatchObject({
    status: 'working',
    url: null,
  })
  await run()
  const video = await asAda.query(api.api.videos.get, { id })
  // The give-up timer ran too, and left the finished video alone.
  expect(video).toMatchObject({ status: 'done' })
  expect(video?.url).toMatch(/^https?:/)
  expect(await asBob.query(api.api.videos.get, { id })).toBeNull()
  expect(await t.run((ctx) => ctx.db.query('usage').take(10))).toMatchObject([
    { kind: 'media', label: 'Video', model: 'google/veo-3.1', aiCost: 0.8 },
  ])
  expect(made).toMatchObject({ started: ['google/veo-3.1'], checks: 2 })
})

test('where the gateway cannot start videos in the background, it waits for one', async () => {
  const { t, asAda, start, run } = await setup()
  made.async = false
  const id = await start()
  await run()
  expect(await asAda.query(api.api.videos.get, { id })).toMatchObject({
    status: 'done',
  })
  expect(await t.run((ctx) => ctx.db.query('usage').take(10))).toMatchObject([
    { label: 'Video', aiCost: 0.5 },
  ])
})

test('a failed video says why', async () => {
  const { asAda, start, run } = await setup()
  made.fail = true
  const id = await start()
  await run()
  expect(await asAda.query(api.api.videos.get, { id })).toMatchObject({
    status: 'failed',
    error: 'The prompt was blocked.',
  })
})

test('finishing converges: a late file still lands, and nothing undoes a done video', async () => {
  const { t, asAda, start } = await setup()
  const id = await start()
  const finish = (args: {
    storageId?: Awaited<ReturnType<typeof store>>
    error?: string
  }) => t.mutation(internal.api.videos.finish, { id, ...args })
  const store = () =>
    t.run((ctx) => ctx.storage.store(new Blob(['mp4'], { type: 'video/mp4' })))

  await finish({ error: 'It took too long. Try again.' })
  expect(await asAda.query(api.api.videos.get, { id })).toMatchObject({
    status: 'failed',
  })
  const storageId = await store()
  await finish({ storageId })
  await finish({ storageId })
  await finish({ error: 'It took too long. Try again.' })
  expect(await asAda.query(api.api.videos.get, { id })).toMatchObject({
    status: 'done',
    storageId,
  })
})
