import type { LanguageModelV4Message } from '@ai-sdk/provider'
import type { LanguageModelMiddleware } from 'ai'

/**
 * Put between the instructions that stay the same and the ones that change
 * each reply (the time, a talked-over note, a command). `cachePrompt` sends
 * what comes after it with the message being answered, so the tools, the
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
 * `CHANGES_EACH_REPLY`, and the part that changes is added to the message
 * being answered, the last user message. It stays there on later steps: as
 * a message of its own after a tool result, it read as a new request, and a
 * command's instructions in it ran the tool again every step. With `cache`,
 * Anthropic's prompt caching is marked through the gateway twice: after the
 * unchanging instructions, and on the prompt's last message. Each step of a
 * reply then reads the earlier steps back, and the next reply reads this
 * one's history, for a tenth of the price. Other models cache a repeated
 * prefix on their own.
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
    if (!notes.length) return Promise.resolve({ ...params, prompt: history })
    const note = {
      type: 'text',
      text: `<this_reply>\n${notes.join('\n')}\n</this_reply>`,
    } as const
    const answering = history.map((m) => m.role).lastIndexOf('user')
    return Promise.resolve({
      ...params,
      prompt:
        answering === -1
          ? [...history, { role: 'user', content: [note] }]
          : history.map((message, i) =>
              i === answering && message.role === 'user'
                ? { ...message, content: [...message.content, note] }
                : message,
            ),
    })
  },
})
