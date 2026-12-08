import { expect, test } from 'vitest'
import { CHANGES_EACH_REPLY, splitInstructions } from '../../lib/cache'
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'

const split = async (cache: boolean, system: string) => {
  const params = {
    prompt: [
      { role: 'system', content: system },
      { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
    ],
  } as LanguageModelV4CallOptions
  const out = await splitInstructions(cache).transformParams?.({
    type: 'stream',
    params,
    model: {} as never,
  })
  return out?.prompt
}

test('the unchanging instructions are cached, and what changes each reply comes after', async () => {
  expect(
    await split(true, `Be kind.${CHANGES_EACH_REPLY}It is now 5 pm.`),
  ).toEqual([
    {
      role: 'system',
      content: 'Be kind.',
      providerOptions: {
        openaiCompatible: { cache_control: { type: 'ephemeral' } },
      },
    },
    { role: 'system', content: 'It is now 5 pm.' },
    { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
  ])
})

test('models without caching get the same split, unmarked', async () => {
  expect(
    await split(false, `Be kind.${CHANGES_EACH_REPLY}It is now 5 pm.`),
  ).toEqual([
    { role: 'system', content: 'Be kind.' },
    { role: 'system', content: 'It is now 5 pm.' },
    { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
  ])
})
