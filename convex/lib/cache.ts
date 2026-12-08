import type { LanguageModelV4Message } from '@ai-sdk/provider'
import type { LanguageModelMiddleware } from 'ai'

/**
 * Put between the instructions that stay the same and the ones that change
 * each reply (the time, a talked-over note, a command). `splitInstructions`
 * splits there, so the tools and the first part can be cached.
 */
export const CHANGES_EACH_REPLY = '\n<<changes each reply>>\n'

const CACHED = { openaiCompatible: { cache_control: { type: 'ephemeral' } } }

/**
 * Splits the instructions at `CHANGES_EACH_REPLY` into two system messages.
 * With `cache`, the first is marked for Anthropic's prompt caching through
 * the gateway, which then reads the tools and the unchanging instructions
 * back on later replies, for a tenth of the price and a little sooner.
 */
export const splitInstructions = (cache: boolean): LanguageModelMiddleware => ({
  specificationVersion: 'v4',
  transformParams: ({ params }) =>
    Promise.resolve({
      ...params,
      prompt: params.prompt.flatMap<LanguageModelV4Message>((message) => {
        if (message.role !== 'system') return [message]
        const [fixed = '', ...rest] = message.content.split(CHANGES_EACH_REPLY)
        const changing = rest.join('\n')
        return [
          {
            ...message,
            content: fixed,
            ...(cache ? { providerOptions: CACHED } : {}),
          },
          ...(changing ? [{ role: 'system', content: changing } as const] : []),
        ]
      }),
    }),
})
