import * as React from 'react'
import { useUIMessages } from '@convex-dev/agent/react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import { PanelRightIcon } from 'lucide-react'
import { BUILT_IN_COMMANDS } from '@convex/lib/commands'
import { localTimeZone } from '@convex/lib/time'
import { MODELS } from '@convex/lib/models'
import { api } from '~/lib/api'
import { AssistantPanel } from '~/components/assistant-panel'
import { BotAvatar, portraitOf } from '~/components/bot-avatar'
import { ChatMessage } from '~/components/chat-message'
import { EffortMenu } from '~/components/effort-menu'
import { EmailReply } from '~/components/email-reply'
import { ModelMenu } from '~/components/model-menu'
import { PromptForm } from '~/components/prompt-form'
import { Suggestions } from '~/components/suggestions'
import { ThreadMembers } from '~/components/thread-members'
import { Alert, AlertDescription, AlertTitle } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import { SidebarTrigger } from '~/components/ui/sidebar'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '~/components/ui/empty'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from '~/components/ui/message-scroller'
import { errorMessage } from '~/lib/errors'
import { VoiceBar, useCall } from '~/components/voice-call'
import { CommandDialog } from '~/components/command-dialog'
import { commandOf, trackEvent } from '~/lib/analytics'
import type { Attachment } from '~/components/prompt-form'
import type { ChatUIMessage } from '~/components/chat-message'
import type { Doc } from '@convex/_generated/dataModel'

type ChatProps = {
  project: Doc<'projects'>
  bot?: Doc<'bots'>
  /** Whether the right sidebar is open. It lives in the URL as `?panel=true`. */
  panel?: boolean
  /** A message to start the box with. It lives in the URL as `?draft=`. */
  draft?: string
}

/**
 * The one chat with one of the project's assistants: `bot`, or the lead when
 * unset. The first message starts it. It follows the reply down as it
 * streams, unless you scroll up, and glides to the end when you send.
 */
export function Chat(props: ChatProps) {
  return (
    <MessageScrollerProvider autoScroll>
      <ChatView {...props} />
    </MessageScrollerProvider>
  )
}

function ChatView({ project, bot, panel, draft }: ChatProps) {
  const { scrollToEnd } = useMessageScroller()
  const viewport = React.useRef<HTMLDivElement>(null)
  /**
   * Glides to the end, then follows the reply down. The scroller's own smooth
   * scroll snaps instead: following, it jumps to the end on the first resize.
   */
  const glideToEnd = () => {
    const v = viewport.current
    if (!v || v.scrollHeight - v.clientHeight - v.scrollTop < 2) {
      scrollToEnd()
      return
    }
    v.addEventListener('scrollend', () => scrollToEnd(), { once: true })
    v.scrollTo({ top: v.scrollHeight, behavior: 'smooth' })
  }
  const sendMessage = useMutation(api.chat.sendMessage)
  const redo = useMutation(api.chat.redo)
  const stop = useMutation(api.chat.stop)
  const commands = useQuery(api.commands.list, { projectId: project._id })
  const threadId =
    useQuery(api.threads.main, {
      projectId: project._id,
      botId: bot?._id,
    }) ?? undefined
  const [creatingCommand, setCreatingCommand] = React.useState(false)
  const lead = bot?.name ?? project.name
  const { call, caller, startCall } = useCall()
  // Talking in this chat: the call is on, with this assistant.
  const talking =
    caller !== undefined &&
    caller.target.projectId === project._id &&
    caller.target.botId === bot?._id &&
    (call.status !== 'idle' || call.error !== undefined)
  const { results } = useUIMessages(
    api.chat.listMessages,
    threadId ? { threadId } : 'skip',
    { initialNumItems: 50, stream: true },
  )
  const messages = results as Array<ChatUIMessage>
  // Only messages that start with 📨 can be emails (`emails.receive`), so
  // most chats never ask, and a new message from you doesn't re-ask.
  const emailIds = messages
    .filter((m) => m.role === 'assistant' && m.text.startsWith('📨'))
    .map((m) => m.id)
  const emails = useQuery(
    api.emails.forMessages,
    threadId && emailIds.length ? { threadId, messageIds: emailIds } : 'skip',
  )
  const last = messages.at(-1)
  const lastPrompt = messages.filter((m) => m.role === 'user').at(-1)
  const isBusy =
    last?.role === 'user' ||
    last?.status === 'pending' ||
    last?.status === 'streaming'
  const isWaiting =
    isBusy &&
    !(
      last.role === 'assistant' &&
      last.parts.some(
        (p) =>
          (p.type === 'text' && p.text.trim() !== '') ||
          p.type.startsWith('tool-'),
      )
    )

  const [error, send] = React.useActionState(
    async (
      _previous: string | undefined,
      input:
        | { prompt: string; files?: Array<Attachment> }
        /** Answer your message `redo` again, after replacing its text with `prompt` when set. */
        | { redo: string; prompt?: string },
    ) => {
      const timeZone = localTimeZone()
      try {
        if (!('redo' in input)) {
          await sendMessage({
            projectId: project._id,
            botId: bot?._id,
            ...input,
            timeZone,
          })
          trackEvent('message_sent', {
            assistant: bot ? 'bot' : 'lead',
            model: (bot ? bot.model : project.model) ?? MODELS.chat,
            effort: (bot ? bot.effort : project.effort) ?? 'medium',
            command: commandOf(input.prompt),
            attachments: input.files?.length ?? 0,
          })
        } else if (threadId) {
          await redo({
            threadId,
            messageId: input.redo,
            prompt: input.prompt,
            timeZone,
          })
          trackEvent('message_redone', { edited: input.prompt !== undefined })
        }
        // Once your message is in the chat, so it glides all the way to it.
        requestAnimationFrame(glideToEnd)
        return undefined
      } catch (e) {
        return errorMessage(e, 'Could not send your message. Try again.')
      }
    },
    undefined,
  )

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col">
        <header className="@container flex items-center gap-2 px-4 py-3">
          <SidebarTrigger />
          <BotAvatar portrait={portraitOf(bot ?? project)} className="size-6" />
          <h1 className="truncate text-sm font-medium">{lead}</h1>
          <ThreadMembers project={project} bot={bot} />
          <div className="ml-auto flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={panel ? 'Hide details' : 'Show details'}
              title={panel ? 'Hide details' : 'Show details'}
              aria-pressed={panel}
              render={
                <Link
                  to="."
                  search={(prev) => ({
                    ...prev,
                    panel: panel ? undefined : true,
                  })}
                />
              }
              nativeButton={false}
            >
              <PanelRightIcon />
            </Button>
          </div>
        </header>
        {!threadId ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <Empty>
              <EmptyHeader>
                <EmptyTitle>What should {lead} work on?</EmptyTitle>
                <EmptyDescription>
                  {(bot ? bot.role : project.brief) || `Ask ${lead} anything.`}{' '}
                  {bot ? (
                    <Link
                      to="/p/$projectId/bots"
                      params={{ projectId: project._id }}
                      search={{ edit: bot._id }}
                    >
                      Edit {bot.name}
                    </Link>
                  ) : (
                    <Link
                      to="/p/$projectId/settings"
                      params={{ projectId: project._id }}
                    >
                      Settings
                    </Link>
                  )}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Suggestions
                  onSelect={(prompt) =>
                    React.startTransition(() => send({ prompt }))
                  }
                />
                {!bot && commands && commands.length > 0 && (
                  <div className="flex flex-wrap justify-center gap-2">
                    {commands.map((c) => (
                      <Button
                        key={c._id}
                        variant="secondary"
                        size="sm"
                        title={c.description}
                        onClick={() =>
                          React.startTransition(() =>
                            send({ prompt: `/${c.name}` }),
                          )
                        }
                      >
                        /{c.name}
                      </Button>
                    ))}
                  </div>
                )}
              </EmptyContent>
            </Empty>
          </div>
        ) : (
          <MessageScroller className="flex-1">
            <MessageScrollerViewport ref={viewport}>
              <MessageScrollerContent className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-6 py-6">
                {messages.map((message) => {
                  const email = emails?.find(
                    (e) => e.chatMessageId === message.id,
                  )
                  return (
                    <MessageScrollerItem
                      key={message.key}
                      messageId={message.key}
                    >
                      <ChatMessage
                        message={message}
                        onSend={
                          isBusy
                            ? undefined
                            : (prompt) =>
                                React.startTransition(() => send({ prompt }))
                        }
                        onEdit={
                          isBusy || message.role !== 'user'
                            ? undefined
                            : (prompt) =>
                                React.startTransition(() =>
                                  send({ redo: message.id, prompt }),
                                )
                        }
                        onRetry={
                          isBusy || message !== last || !lastPrompt
                            ? undefined
                            : () =>
                                React.startTransition(() =>
                                  send({ redo: lastPrompt.id }),
                                )
                        }
                      />
                      {email && (
                        <EmailReply
                          email={email}
                          className={
                            message.role === 'user' ? 'justify-end' : ''
                          }
                        />
                      )}
                    </MessageScrollerItem>
                  )
                })}
                {isWaiting && (
                  <MessageScrollerItem messageId="thinking">
                    <div className="flex shimmer items-center gap-2 px-3 text-sm text-muted-foreground">
                      {lead} is thinking…
                    </div>
                  </MessageScrollerItem>
                )}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
        )}

        <div className="mx-auto flex w-full max-w-2xl flex-col gap-2 px-6 pb-6">
          {(error || last?.status === 'failed') && (
            <Alert variant="destructive">
              <AlertTitle>Request failed</AlertTitle>
              <AlertDescription>
                {error ?? `${lead} couldn't finish that reply. Try again.`}
              </AlertDescription>
            </Alert>
          )}
          {talking ? (
            <VoiceBar />
          ) : (
            <PromptForm
              key={draft}
              defaultValue={draft}
              placeholder={`Message ${lead}…`}
              isBusy={isBusy}
              onStop={threadId ? () => void stop({ threadId }) : undefined}
              onSubmit={(prompt, files) => send({ prompt, files })}
              commands={[
                ...BUILT_IN_COMMANDS.filter(
                  (b) => !commands?.some((c) => c.name === b.name),
                ).map((b) => ({ ...b, builtIn: true })),
                ...(commands ?? []),
              ]}
              onCreateCommand={() => setCreatingCommand(true)}
              onTalk={() => {
                trackEvent('talk_started', { assistant: bot ? 'bot' : 'lead' })
                startCall(
                  { projectId: project._id, botId: bot?._id },
                  {
                    name: lead,
                    portrait: portraitOf(bot ?? project),
                  },
                )
              }}
              tools={
                <>
                  <EffortMenu
                    projectId={project._id}
                    botId={bot?._id}
                    effort={bot ? bot.effort : project.effort}
                  />
                  <ModelMenu
                    projectId={project._id}
                    botId={bot?._id}
                    model={bot ? bot.model : project.model}
                  />
                </>
              }
            />
          )}
          {creatingCommand && (
            <CommandDialog
              projectId={project._id}
              onClose={() => setCreatingCommand(false)}
            />
          )}
        </div>
      </div>
      {panel && (
        <AssistantPanel project={project} bot={bot} threadId={threadId} />
      )}
    </div>
  )
}
