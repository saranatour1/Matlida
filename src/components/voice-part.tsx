import { AudioLinesIcon } from 'lucide-react'
import { ToolStatus } from '~/components/tool-part'
import type { ChatUIMessage } from '~/components/chat-message'

type VoiceToolPart = Extract<
  ChatUIMessage['parts'][number],
  { type: 'tool-generate_voice' }
>

/** An audio clip an assistant read aloud, served from Convex storage. */
export function VoicePart({ part }: { part: VoiceToolPart }) {
  if (part.state !== 'output-available') {
    const failed = part.state === 'output-error'
    return (
      <ToolStatus failed={failed} icon={AudioLinesIcon}>
        {failed
          ? `Couldn’t make the clip: ${part.errorText}`
          : 'Reading it aloud…'}
      </ToolStatus>
    )
  }
  const { url, text } = part.output
  if (!url) {
    return (
      <p className="px-1.5 text-sm text-muted-foreground">
        This clip was deleted.
      </p>
    )
  }
  return (
    <figure className="mx-1.5 flex max-w-sm flex-col gap-1.5">
      <audio controls src={url} className="w-full" />
      <figcaption className="line-clamp-2 text-xs text-muted-foreground">
        {text}
      </figcaption>
    </figure>
  )
}
