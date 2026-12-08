import type { z } from 'zod'
import type { TurnEvent, turnInput } from '@convex/models/threads/calls'

/** Where Convex serves HTTP actions: the deployment's `.convex.site` address, or the next port up for a local backend. */
const siteUrl = () => {
  const url = new URL((import.meta as any).env.VITE_CONVEX_URL as string)
  if (url.hostname.endsWith('.convex.cloud')) {
    url.hostname = url.hostname.replace(/\.convex\.cloud$/, '.convex.site')
  } else {
    url.port = String(Number(url.port) + 1)
  }
  return url.origin
}

/**
 * Posts one call turn's WAV clip to `/call/turn` and yields what streams
 * back, a line at a time: what was heard, each spoken piece, then done.
 */
export const postTurn = async function* (
  turn: z.input<typeof turnInput>,
  clip: Blob,
  token: string | null,
  signal: AbortSignal,
) {
  const query = encodeURIComponent(JSON.stringify(turn))
  const response = await fetch(`${siteUrl()}/call/turn?turn=${query}`, {
    method: 'POST',
    body: clip,
    signal,
    headers: {
      'Content-Type': 'audio/wav',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
  if (!response.ok || !response.body) {
    throw new Error(
      (await response.text()) || "Couldn't reach the assistant. Try again.",
    )
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return
    buffer += value
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (line.trim()) yield JSON.parse(line) as TurnEvent
    }
  }
}
