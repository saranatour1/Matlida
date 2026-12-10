import { expect, test } from 'vitest'
import { CHANGES_EACH_REPLY, cachePrompt } from '../../lib/cache'
import type {
  LanguageModelV4Message,
  LanguageModelV4ToolResultPart,
} from '@ai-sdk/provider'

const CACHED = {
  openaiCompatible: { cache_control: { type: 'ephemeral' } },
}
const system = `Be kind.${CHANGES_EACH_REPLY}It is now 5 pm.`
const note = { type: 'text', text: '<this_reply>\nIt is now 5 pm.\n</this_reply>' }

const lay = async (cache: boolean, prompt: Array<LanguageModelV4Message>) => {
  const out = await cachePrompt(cache).transformParams?.({
    type: 'stream',
    params: { prompt },
    model: {} as never,
  })
  return out?.prompt
}

test('the first step marks the instructions and the message being answered, and the note goes after it', async () => {
  expect(
    await lay(true, [
      { role: 'system', content: system },
      { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
    ]),
  ).toEqual([
    { role: 'system', content: 'Be kind.', providerOptions: CACHED },
    {
      role: 'user',
      content: [{ type: 'text', text: 'Hi', providerOptions: CACHED }, note],
    },
  ])
})

test('a later step marks the last tool result, and the note stays with the message being answered', async () => {
  const call: LanguageModelV4Message = {
    role: 'assistant',
    content: [
      { type: 'tool-call', toolCallId: 'c1', toolName: 'read_page', input: {} },
    ],
  }
  const result: LanguageModelV4ToolResultPart = {
    type: 'tool-result',
    toolCallId: 'c1',
    toolName: 'read_page',
    output: { type: 'text', value: 'The page.' },
  }
  expect(
    await lay(true, [
      { role: 'system', content: system },
      { role: 'user', content: [{ type: 'text', text: 'Read it' }] },
      call,
      { role: 'tool', content: [result] },
    ]),
  ).toEqual([
    { role: 'system', content: 'Be kind.', providerOptions: CACHED },
    { role: 'user', content: [{ type: 'text', text: 'Read it' }, note] },
    call,
    { role: 'tool', content: [{ ...result, providerOptions: CACHED }] },
  ])
})

test('the prompt never ends on a note of its own after a tool result, so a command is not asked again', async () => {
  // A /voice reply ran generate_voice every step when the command's
  // instructions came after each result as a new user message.
  const call: LanguageModelV4Message = {
    role: 'assistant',
    content: [
      { type: 'tool-call', toolCallId: 'v1', toolName: 'generate_voice', input: {} },
    ],
  }
  const laid = await lay(false, [
    { role: 'system', content: `Be kind.${CHANGES_EACH_REPLY}Read it aloud with generate_voice.` },
    { role: 'user', content: [{ type: 'text', text: '/voice hello' }] },
    call,
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'v1',
          toolName: 'generate_voice',
          output: { type: 'json', value: { url: 'https://clip' } },
        },
      ],
    },
  ])
  expect(laid?.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool'])
})

test('models without caching get the same layout, unmarked', async () => {
  expect(
    await lay(false, [
      { role: 'system', content: system },
      { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
    ]),
  ).toEqual([
    { role: 'system', content: 'Be kind.' },
    { role: 'user', content: [{ type: 'text', text: 'Hi' }, note] },
  ])
})

test('instructions with nothing that changes add no note', async () => {
  expect(
    await lay(true, [
      { role: 'system', content: 'Be kind.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Look' },
          { type: 'file', mediaType: 'image/png', data: { type: 'url', url: new URL('https://example.com/a.png') } },
        ],
      },
    ]),
  ).toEqual([
    { role: 'system', content: 'Be kind.', providerOptions: CACHED },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Look' },
        {
          type: 'file',
          mediaType: 'image/png',
          data: { type: 'url', url: new URL('https://example.com/a.png') },
          providerOptions: CACHED,
        },
      ],
    },
  ])
})
