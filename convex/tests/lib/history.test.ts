import { expect, test } from 'vitest'
import { forHistory } from '../../lib/attachments'
import type { ModelMessage } from 'ai'

const url = new URL('https://example.com/f')

test('older messages keep their words and tool calls, not their reasoning or attachments', () => {
  const history: Array<ModelMessage> = [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'What is this?' },
        { type: 'file', data: url, mediaType: 'image/png' },
        {
          type: 'file',
          data: url,
          mediaType: 'application/pdf',
          filename: 'menu.pdf',
        },
      ],
    },
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'A long think about the picture.' },
        {
          type: 'tool-call',
          toolCallId: 'n1',
          toolName: 'get_news',
          input: {},
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'n1',
          toolName: 'get_news',
          output: { type: 'json', value: { stories: [] } },
        },
      ],
    },
    // A step that only reasoned has nothing left to send.
    { role: 'assistant', content: [{ type: 'reasoning', text: 'Hmm.' }] },
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'Now answer.' },
        { type: 'text', text: 'A cat, and a menu.' },
      ],
    },
  ]
  expect(history.flatMap(forHistory)).toEqual([
    {
      role: 'user',
      content: [
        { type: 'text', text: 'What is this?' },
        { type: 'text', text: '[picture attached earlier]' },
        { type: 'text', text: '[menu.pdf attached earlier]' },
      ],
    },
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolCallId: 'n1',
          toolName: 'get_news',
          input: {},
        },
      ],
    },
    history[2],
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'A cat, and a menu.' }],
    },
  ])
})
