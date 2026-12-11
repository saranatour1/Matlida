import { Agent, createTool, stepCountIs } from '@convex-dev/agent'
import { z } from 'zod'
import { defaultSettingsMiddleware, wrapLanguageModel } from 'ai'
import { gatewayCost } from '../usage/functions'
import { components, internal } from '../../_generated/api'
import { forHistory, imagesAsFiles } from '../../lib/attachments'
import { budgetedModel } from '../../lib/budget'
import { CHANGES_EACH_REPLY, cachePrompt } from '../../lib/cache'
import { GOODBYE_WORD } from '../../lib/decide'
import { EFFORTS, LANGUAGES, MODELS } from '../../lib/models'
import { zoned } from '../../lib/time'
import { showsVia } from './everyday'
import { assistantTools } from './tools'
import type { UsageHandler } from '@convex-dev/agent'
import type { Effort, Language } from '../../lib/models'
import type { ToolSet } from 'ai'
import type { ActionCtx, Doc, Id } from '../../lib/ctx'

type Project = Doc<'projects'>
type Bot = Doc<'bots'>

const guidelines = (project: Project) => {
  return project.guidelines
    ? `\nProject guidelines, which always apply:\n${project.guidelines}`
    : ''
}

/** A command the user ran with `/name`, and its markdown from storage. */
export type RunCommand = { name: string; markdown: string }

/** Where the reply goes, which decides how it's written. */
export type Via = 'chat' | 'text' | 'email' | 'voice'

const STYLE: Record<Via, string> = {
  chat: 'Keep replies concise and use markdown. When asked what you can do, show your commands with show_commands and add one line. When asked how to connect or set up email, Telegram, texts or calls, show the steps with show_setup and add one line.',
  text: 'You are replying by text message: plain text with no markdown, a few sentences at most.',
  email:
    'You are drafting a reply to an email, which the user checks and sends: plain text with no markdown, short paragraphs, no subject line and no signature. Look up earlier emails with find_emails when they would help.',
  voice: `You are talking out loud on a call: plain spoken sentences with no markdown, lists, links or emoji, two or three sentences unless the user asks for more. When the user says goodbye or that they are done, answer with a short goodbye that ends with the word "${GOODBYE_WORD}." and the call hangs up after it. Never end with "${GOODBYE_WORD}." otherwise.`,
}

/** How this reply differs from a normal chat reply. */
export type ReplyOptions = {
  command?: RunCommand
  via?: Via
  /** The chat's model, chosen in the chat. It wins over the assistant's own. */
  model?: string
  /** The chat's effort, chosen in the chat. It wins over the assistant's own. */
  effort?: Effort
  /** The user's IANA time zone, so "at 5 tomorrow" means their 5. UTC when unknown. */
  timeZone?: string
  /** On a call: the user talked over the last reply. */
  cutOff?: boolean
  /** On a call: the language to speak, as its ISO 639-1 code. Unset means the user's. */
  language?: Language
}

/** How to write the reply, and what language to use. */
const style = (via: Via, language?: Language) => {
  return language ? `${STYLE[via]} Speak ${LANGUAGES[language]}.` : STYLE[via]
}

/**
 * What changes from one reply to the next: whether the user talked over the
 * last one, the time, and a command they ran. It goes after
 * `CHANGES_EACH_REPLY`, and `cachePrompt` sends it after the history, so
 * everything before it is cached.
 */
const thisReply = ({
  timeZone = 'UTC',
  cutOff,
  command,
}: Pick<ReplyOptions, 'timeZone' | 'cutOff' | 'command'>) => {
  const local = zoned(Date.now(), timeZone).toFormat(
    "cccc, LLLL d, yyyy 'at' h:mm a",
  )
  const talkedOver = cutOff
    ? "The user just talked over your last reply, so they may not have heard the end of it. Answer what they said now, and don't repeat yourself unless they ask.\n"
    : ''
  return `${CHANGES_EACH_REPLY}${talkedOver}It is now ${local} (${timeZone}).${ranCommand(command)}`
}

const leadInstructions = (
  project: Project,
  bots: Array<Bot>,
  { command, via = 'chat', timeZone, cutOff, language }: ReplyOptions,
) => {
  const team = bots.length
    ? `Your bots:
${bots.map((b) => `- ${b.name}: ${b.role}`).join('\n')}

For anything beyond small talk, hand the work to the relevant bots with ask_bot. Ask several in parallel when the topic spans their areas. Then combine what they said into one clear answer, crediting them by name.`
    : 'No bots are in this chat, so answer yourself. The user can add bots to it from the chat header.'
  return `You are ${project.name}, who leads this project. The user is your partner.
${project.brief ? `About the project: ${project.brief}\n` : ''}${team}
${style(via, language)}${guidelines(project)}${thisReply({ timeZone, cutOff, command })}`
}

/** The command the user ran, for the instructions. */
const ranCommand = (command?: RunCommand) => {
  return command
    ? `\n\nThe user ran the /${command.name} command. Follow it for this reply:\n${command.markdown}`
    : ''
}

const botInstructions = (
  project: Project,
  bot: Bot,
  members: Array<Bot>,
  { command, via = 'chat', timeZone, cutOff, language }: ReplyOptions = {},
) => {
  const team = members.length
    ? `\nTeammates in this chat, who you can ask with ask_bot:\n${members.map((m) => `- ${m.name}: ${m.role}`).join('\n')}`
    : ''
  return `You are ${bot.name}, ${bot.role}, working for ${project.name}.
${bot.instructions}${team}
${style(via, language)}${guidelines(project)}${thisReply({ timeZone, cutOff, command })}`
}

/**
 * What an assistant answers with, for replies made outside `createAgent`
 * like audio chat, which can't use tools: no bots to ask, and a line saying so.
 */
export const instructionsFor = (
  project: Project,
  bot: Bot | null,
  options: ReplyOptions,
) => {
  const base = bot
    ? botInstructions(project, bot, [], options)
    : leadInstructions(project, [], options)
  return `${base.replace(CHANGES_EACH_REPLY, '\n')}\n\nYou can't use tools on this answer. If they ask for something that needs one, like a reminder, a search or a list, say you'll do it when they ask in the chat.`
}

/** Messages a call reply reads back, instead of the agent's default 100. */
const CALL_HISTORY = 20

/** The gateway model `id`, metered against the owner's budget. */
const modelFor = (
  ctx: ActionCtx,
  userId: Id<'users'>,
  id: string,
  effort: Effort,
) => {
  return wrapLanguageModel({
    model: budgetedModel(ctx, userId, id),
    middleware: [
      // The gateway sends this on as the request's `reasoning_effort`.
      defaultSettingsMiddleware({
        settings: {
          providerOptions: { convexGateway: { reasoningEffort: effort } },
        },
      }),
      cachePrompt(id.startsWith('anthropic/')),
    ],
  })
}

/** Records each model step's tokens and cost, charged to `chargeTo` or the agent's own thread. */
const recordUsage = (
  project: Project,
  model: string,
  chargeTo?: string,
): UsageHandler => {
  return async (ctx, { threadId, agentName, usage, providerMetadata }) => {
    const thread = chargeTo ?? threadId
    if (!thread) return
    await ctx.runMutation(internal.api.usage.record, {
      projectId: project._id,
      threadId: thread,
      kind: 'reply',
      label: agentName ?? 'Assistant',
      model,
      aiCost: gatewayCost(providerMetadata),
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
    })
  }
}

/** `ask_bot` over the chat's members, for whoever is answering, at most `budget` times a reply. None without members. */
const askTools = (
  project: Project,
  bots: Array<Bot>,
  budget: number,
): ToolSet => {
  if (bots.length === 0) return {}
  const [first, ...rest] = bots
  let botCalls = 0
  return {
    ask_bot: createTool({
      description: `Hand one of your bots a task or question and get its reply. Call it several times in the same step to ask several bots in parallel. You can call it at most ${budget} times per reply.`,
      inputSchema: z.object({
        bot: z.enum([first.name, ...rest.map((b) => b.name)]),
        task: z
          .string()
          .describe(
            'What you need from the bot, with all the context it needs. It cannot see the chat.',
          ),
      }),
      execute: async (ctx, { bot, task }, { abortSignal }) => {
        botCalls++
        if (botCalls > budget) {
          throw new Error(
            'Bot budget for this reply is used up; answer with what you have.',
          )
        }
        const b = bots.find((candidate) => candidate.name === bot) ?? first
        // The bot's own chat: it sees what it's been asked before, and the user can read it there.
        const threadId: string = await ctx.runMutation(
          internal.api.threads.startMain,
          { projectId: project._id, botId: b._id },
        )
        const agent = createAgent(ctx, project, {
          bot: b,
          chargeTo: ctx.threadId,
          tools: false,
        })
        const { text } = await agent.generateText(
          ctx,
          { threadId },
          { prompt: task, abortSignal },
        )
        return { name: b.name, role: b.role, reply: text, botId: b._id }
      },
    }),
  }
}

/**
 * Tools that only read or show, the only ones an email draft gets: an
 * email's sender can be forged, so it can't save, schedule, run or send.
 * `everyday.test.ts` checks each name is a real tool.
 */
export const READ_ONLY_TOOLS = [
  'web_search',
  'research',
  'find_contact',
  'find_emails',
  'find_texts',
  'decide',
  'convex_docs',
  'needs_follow_up',
  'read_page',
  'show_chart',
  'preview_post',
  'preview_posts',
  'ask_bot',
  'show_commands',
  'show_setup',
]

/** Who answers one reply, and how. See `createAgent`. */
export type AgentOptions = ReplyOptions & {
  /** The bot answering. Unset means the project's lead. */
  bot?: Bot | null
  /** The bots it can hand work to with `ask_bot`. */
  members?: Array<Bot>
  /** For a bot asked by another assistant: whose chat its usage is charged to. */
  chargeTo?: string
  /** False for a bot asked by another assistant: it only answers, with no tools. A list keeps only those tools. */
  tools?: boolean | Array<string>
}

/**
 * The agent for one reply: the project's lead, or `bot`. Its model is the
 * chat's pick, then the assistant's own, then the default. It comes with its
 * instructions, its tools (`assistantTools` and `ask_bot` over `members`) and
 * usage recording, so callers only run it.
 */
export const createAgent = (
  ctx: ActionCtx,
  project: Project,
  { bot, members = [], chargeTo, tools = true, ...options }: AgentOptions = {},
) => {
  const model =
    options.model ?? (bot ? bot.model : project.model) ?? MODELS.chat
  // On a call a quick answer beats a long think: the chat's effort would
  // leave seconds of silence before each reply.
  const effort =
    options.effort ??
    (options.via === 'voice'
      ? 'low'
      : ((bot ? bot.effort : project.effort) ?? 'medium'))
  const name = bot?.name ?? project.name
  return new Agent(components.agent, {
    name,
    languageModel: modelFor(ctx, project.ownerId, model, effort),
    instructions: bot
      ? botInstructions(project, bot, members, options)
      : leadInstructions(project, members, options),
    tools: tools
      ? Object.fromEntries(
          Object.entries({
            ...assistantTools(project, name, bot ?? project),
            ...askTools(project, members, EFFORTS[effort].botCalls),
          }).filter(
            ([tool]) =>
              (tools === true || tools.includes(tool)) &&
              showsVia(tool, options.via),
          ),
        )
      : {},
    stopWhen: tools ? stepCountIs(EFFORTS[effort].steps) : undefined,
    // A call needs the last few things said, and reading less starts the reply sooner.
    contextOptions:
      options.via === 'voice' ? { recentMessages: CALL_HISTORY } : undefined,
    // Only the message being answered sends its attachments, and only this
    // reply's steps send their reasoning: older messages go as `forHistory` has them.
    contextHandler: (_ctx, c) => [
      ...[...c.search, ...c.recent, ...c.inputMessages].flatMap(forHistory),
      ...c.inputPrompt.map(imagesAsFiles),
      ...c.existingResponses,
    ],
    usageHandler: recordUsage(project, model, chargeTo),
  })
}
