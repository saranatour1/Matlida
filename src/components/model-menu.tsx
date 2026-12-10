import { useMutation } from 'convex/react'
import { CpuIcon } from 'lucide-react'
import {
  CHAT_MODELS,
  MEDIA_DEFAULTS,
  MEDIA_MODELS,
  MODELS,
  modelName,
} from '@convex/lib/models'
import { api } from '~/lib/api'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { InputGroupButton } from '~/components/ui/input-group'
import { attempt } from '~/lib/attempt'
import { trackEvent } from '~/lib/analytics'
import type { MediaKind, MediaModel, MediaPicks } from '@convex/lib/models'
import type { Id } from '@convex/_generated/dataModel'

const TITLES = {
  chat: ['Model for this chat', "Switching keeps the chat's history."],
  image: ['Model for /image', 'Pictures in this chat from now on.'],
  video: ['Model for /video', 'Videos in this chat from now on.'],
  voice: ['Model for /voice', 'Audio clips in this chat from now on.'],
} as const

/**
 * Picks the model the chat's assistant replies with, or, with `kind`, the
 * one its `/image`, `/video` or `/voice` uses. Saved on the assistant at
 * once. "Default" goes back to the app's default.
 */
export function ModelMenu({
  projectId,
  botId,
  assistant,
  kind,
}: {
  projectId: Id<'projects'>
  /** The bot, or unset for the lead. */
  botId?: Id<'bots'>
  /** The assistant's own picks, where it has them. */
  assistant: MediaPicks & { model?: string }
  /** A media command's models, in place of the chat's. */
  kind?: MediaKind
}) {
  const setModel = useMutation(api.threads.setModel)
  const setMediaModel = useMutation(api.threads.setMediaModel)
  const models: Record<string, MediaModel> = kind
    ? MEDIA_MODELS[kind]
    : CHAT_MODELS
  const fallback = kind ? MEDIA_DEFAULTS[kind] : MODELS.chat
  const current = (kind ? assistant[`${kind}Model`] : assistant.model) ?? fallback
  const nameOf = (id: string) =>
    kind ? (Object.hasOwn(models, id) ? models[id].name : id) : modelName(id)
  const [title, hint] = TITLES[kind ?? 'chat']
  const pick = (next: string | undefined) => {
    trackEvent('model_changed', {
      model: next ?? 'default',
      assistant: botId ? 'bot' : 'lead',
      kind: kind ?? 'chat',
    })
    const model = next ?? null
    void attempt(
      kind
        ? setMediaModel({ projectId, botId, kind, model })
        : setModel({ projectId, botId, model }),
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <InputGroupButton
            variant="ghost"
            size="sm"
            className="h-8 gap-1 px-2.5"
          />
        }
        aria-label={title}
        title={title}
      >
        <CpuIcon className="text-muted-foreground" />
        <span className="max-w-32 truncate text-xs">{nameOf(current)}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="min-w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {title}
            <span className="block text-xs font-normal text-muted-foreground">
              {hint}
            </span>
          </DropdownMenuLabel>
          {Object.entries(models).map(([id, m]) => (
            <DropdownMenuItem
              key={id}
              onClick={() => pick(id)}
              data-checked={id === current}
            >
              <span className="flex flex-col">
                {m.name}
                <span className="text-xs text-muted-foreground">
                  {m.maker} · {m.note}
                </span>
              </span>
            </DropdownMenuItem>
          ))}
          {!Object.hasOwn(models, current) && (
            <DropdownMenuItem data-checked>{current}</DropdownMenuItem>
          )}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => pick(undefined)}>
          <span className="flex flex-col">
            Default
            <span className="text-xs text-muted-foreground">
              {nameOf(fallback)}
            </span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
