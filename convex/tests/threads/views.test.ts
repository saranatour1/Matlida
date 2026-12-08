import { safeValidateTypes } from '@ai-sdk/provider-utils'
import { expect, test } from 'vitest'
import { BUILT_IN_COMMANDS } from '../../lib/commands'
import { assistantTools } from '../../models/threads/tools'
import type { FlexibleSchema } from '@ai-sdk/provider-utils'
import type { Doc, Id } from '../../lib/ctx'

const project = {
  _id: 'p1' as Id<'projects'>,
  name: 'Matilda',
} as Doc<'projects'>
const tools = assistantTools(project, 'Ivy')

const accepts = async <T>(schema: FlexibleSchema<T>, value: unknown) =>
  (await safeValidateTypes({ value, schema })).success

const chart = {
  title: 'Signups',
  kind: 'bar',
  series: ['Web', 'Telegram'],
  points: [
    { label: 'Mon', values: [3, 1] },
    { label: 'Tue', values: [5, 2] },
  ],
}

test('a chart needs one value per series, and a pie has one series', async () => {
  const schema = tools.show_chart.inputSchema
  expect(await accepts(schema, chart)).toBe(true)
  expect(
    await accepts(schema, {
      ...chart,
      points: [{ label: 'Mon', values: [3] }],
    }),
  ).toBe(false)
  expect(await accepts(schema, { ...chart, kind: 'pie' })).toBe(false)
})

test('/chart and /preview are built in, and /posts previews its drafts', () => {
  const byName = Object.fromEntries(BUILT_IN_COMMANDS.map((c) => [c.name, c]))
  expect(byName.chart.markdown).toContain('show_chart')
  expect(byName.preview.markdown).toContain('preview_posts')
  expect(byName.posts.markdown).toContain('preview_posts')
})

test('previews come as sets: several labelled versions, Discord included, at most twelve', async () => {
  const schema = tools.preview_posts.inputSchema
  const posts = ['Punchy', 'Story', 'Question'].flatMap((label) =>
    (['linkedin', 'x', 'discord'] as const).map((platform) => ({
      platform,
      label,
      text: `${label} post`,
      ...(platform === 'discord' && { channel: 'announcements' }),
    })),
  )
  expect(await accepts(schema, { posts })).toBe(true)
  expect(await accepts(schema, { posts: [...posts, ...posts] })).toBe(false)
})
