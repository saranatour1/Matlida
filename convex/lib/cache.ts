import type { LanguageModelV4Message } from '@ai-sdk/provider'
import type { LanguageModelMiddleware } from 'ai'

/**
 * Put between the instructions that stay the same and the ones that change
 * each reply (the time, a talked-over note, a command). `cachePrompt` sends
 * what comes after it at the very end of the prompt, so the tools, the
 * unchanging instructions and the history before it can all be cached.
 */
export const CHANGES_EACH_REPLY = '\n<<changes each reply>>\n'

const CACHED = { openaiCompatible: { cache_control: { type: 'ephemeral' } } }

/**
 * Marks the message's last part as the end of a cached prefix. The gateway
 * honors a mark on a tool result, and on a user message only when it has
 * more than one part (one text part is sent as a plain string, unmarked).
 */
const markLast = (message: LanguageModelV4Message): LanguageModelV4Message => {
  if (message.role !== 'user' && message.role !== 'tool') return message
  const last = message.content.length - 1
  return {
    ...message,
    content: message.content.map((part, i) =>
      i === last
        ? { ...part, providerOptions: { ...part.providerOptions, ...CACHED } }
        : part,
    ),
  } as LanguageModelV4Message
}

/**
 * Lays out each model call for prompt caching. The instructions are split at
 * `CHANGES_EACH_REPLY`, and the part that changes goes after the history, in
 * the last user turn. With `cache`, Anthropic's prompt caching is marked
 * through the gateway twice: after the unchanging instructions, and on the
 * last message before the note. Each step of a reply then reads the earlier
 * steps back, and the next reply reads this one's history, for a tenth of
 * the price. Other models cache a repeated prefix on their own.
 */
export const cachePrompt = (cache: boolean): LanguageModelMiddleware => ({
  specificationVersion: 'v4',
  transformParams: ({ params }) => {
    const notes: Array<string> = []
    const prompt = params.prompt.map((message): LanguageModelV4Message => {
      if (message.role !== 'system') return message
      const [fixed = '', ...rest] = message.content.split(CHANGES_EACH_REPLY)
      if (rest.length) notes.push(rest.join('\n'))
      return {
        ...message,
        content: fixed,
        ...(cache ? { providerOptions: CACHED } : {}),
      }
    })
    const last = prompt.at(-1)
    const history =
      cache && last ? [...prompt.slice(0, -1), markLast(last)] : prompt
    const end = history.at(-1)
    if (!notes.length || !end) {
      return Promise.resolve({ ...params, prompt: history })
    }
    const note = {
      type: 'text',
      text: `<this_reply>\n${notes.join('\n')}\n</this_reply>`,
    } as const
    return Promise.resolve({
      ...params,
      prompt:
        end.role === 'user'
          ? [...history.slice(0, -1), { ...end, content: [...end.content, note] }]
          : [...history, { role: 'user', content: [note] }],
    })
  },
})
