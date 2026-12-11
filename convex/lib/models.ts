/** The AI gateway models the app uses, by job. Plain strings, so the browser can show them too. */
export const MODELS = {
  chat: 'anthropic/claude-sonnet-5',
  /** Fast and cheap, for `quick_summary`. */
  summary: 'google/gemini-2.5-flash',
  search: 'perplexity/sonar',
  research: 'perplexity/sonar-pro',
  transcription: 'openai/whisper-large-v3-turbo',
  speech: 'hexgrad/kokoro-82m',
  /** Hears and answers in voice in one request: the live answer on calls, and phone calls. */
  audioChat: 'openai/gpt-audio-mini',
  /** TypeSafe's Jev, for `decide`: typed picks with probabilities. */
  decide: '~typesafe/jev-latest',
  /** OpenAI's Decisions model, for calls: whether a turn needs the assistant's tools, and whether to hang up. */
  callDecide: 'openai/gpt-6-luna-decisions',
  image: 'openai/gpt-image-2',
  video: 'google/veo-3.1-fast',
} as const

export type Job = keyof typeof MODELS

/**
 * What each job is, for the Models page: its name, the model's name and
 * maker, and where you meet it, in the order and groups the page shows.
 */
export const JOBS = {
  chat: {
    group: 'Thinking and writing',
    name: 'Replies',
    model: 'Claude Sonnet 5',
    maker: 'Anthropic',
    note: 'Every answer in chats, texts, email drafts and calls, with all the tools. Pick another per assistant or per chat.',
  },
  summary: {
    group: 'Thinking and writing',
    name: 'Quick summaries',
    model: 'Gemini 2.5 Flash',
    maker: 'Google',
    note: '/tldr and quick_summary: short summaries of long text, fast and cheap.',
  },
  decide: {
    group: 'Thinking and writing',
    name: 'Decisions',
    model: 'Jev',
    maker: 'TypeSafe',
    note: '/decide: picks between options, with the odds for each. Also checks what from earlier still needs a follow-up, in chats, texts and calls.',
  },
  callDecide: {
    group: 'Voice',
    name: 'Call decisions',
    model: 'GPT-6 Luna Decisions',
    maker: 'OpenAI',
    note: 'On calls, as soon as you’ve spoken: whether the live answer will do or the assistant needs its tools, and whether to hang up after the reply.',
  },
  search: {
    group: 'Looking things up',
    name: 'Web search',
    model: 'Sonar',
    maker: 'Perplexity',
    note: 'Current facts with sources in any reply, and the news briefing.',
  },
  research: {
    group: 'Looking things up',
    name: 'Research',
    model: 'Sonar Pro',
    maker: 'Perplexity',
    note: '/research and /report: longer briefs across many sources.',
  },
  transcription: {
    group: 'Voice',
    name: 'Hearing you',
    model: 'Whisper large v3 turbo',
    maker: 'OpenAI',
    note: 'What you say on calls and with the mic button, as text.',
  },
  speech: {
    group: 'Voice',
    name: 'Speaking',
    model: 'Kokoro 82M',
    maker: 'hexgrad',
    note: 'Reads replies out on calls, in each assistant’s own voice, and /voice clips. Pick another for /voice per chat in the prompt box.',
  },
  audioChat: {
    group: 'Voice',
    name: 'Live answers on calls',
    model: 'GPT Audio mini',
    maker: 'OpenAI',
    note: 'Hears you and answers in voice in one step, as soon as you stop talking. It plays when no tools are needed; the rest goes to the assistant’s own model. Also speaks on phone calls you dial out.',
  },
  image: {
    group: 'Images and video',
    name: 'Images',
    model: 'GPT Image 2',
    maker: 'OpenAI',
    note: '/image: pictures from a description, saved in your Convex storage. Pick another per chat in the prompt box.',
  },
  video: {
    group: 'Images and video',
    name: 'Videos',
    model: 'Veo 3.1 Fast',
    maker: 'Google',
    note: '/video: 8-second clips from a description, made in the background and saved in your Convex storage. Pick another per chat in the prompt box.',
  },
} satisfies Record<
  Job,
  { group: string; name: string; model: string; maker: string; note: string }
>

/** Kokoro voices the assistants speak in on calls. */
export const VOICES = [
  'af_heart',
  'af_bella',
  'af_nicole',
  'am_adam',
  'am_michael',
  'bm_george',
] as const

/** How the Kokoro voices are shown. */
export const VOICE_NAMES: Record<(typeof VOICES)[number], string> = {
  af_heart: 'Heart',
  af_bella: 'Bella',
  af_nicole: 'Nicole',
  am_adam: 'Adam',
  am_michael: 'Michael',
  bm_george: 'George',
}

/** Languages a call can be held in, by ISO 639-1 code. Unset means whatever you speak. */
export const LANGUAGES = {
  en: 'English',
  ar: 'Arabic',
  fr: 'French',
  es: 'Spanish',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  tr: 'Turkish',
  hi: 'Hindi',
  ja: 'Japanese',
  zh: 'Chinese',
} as const
export type Language = keyof typeof LANGUAGES

/** An assistant's voice, stable for its name. Matilda's is hers alone. */
export const voiceFor = (name: string): (typeof VOICES)[number] => {
  if (name === 'Matilda') return VOICES[0]
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return VOICES[1 + (hash % (VOICES.length - 1))]
}

/** What `/image`, `/video` and `/voice` make, each with its own model. */
export type MediaKind = 'image' | 'video' | 'voice'

/** A picture, video or speech model the prompt box offers. A speech model names the voice it speaks in. */
export type MediaModel = {
  name: string
  maker: string
  note: string
  voice?: string
}

/**
 * The models the prompt box offers for `/image`, `/video` and `/voice`, by
 * gateway id; the first of each is the default (`MODELS`). All are served by
 * the gateway (`GET /v1/models`). The defaults and Gemini 2.5 Flash Image were
 * tried live; the rest are listed, not tried.
 */
export const MEDIA_MODELS = {
  image: {
    'openai/gpt-image-2': {
      name: 'GPT Image 2',
      maker: 'OpenAI',
      note: 'The default: follows the prompt closely.',
    },
    'google/gemini-3.1-flash-image': {
      name: 'Gemini 3.1 Flash Image',
      maker: 'Google',
      note: 'Fast, good with text in pictures.',
    },
    'google/gemini-3-pro-image': {
      name: 'Gemini 3 Pro Image',
      maker: 'Google',
      note: 'Google’s most detailed.',
    },
    'google/gemini-2.5-flash-image': {
      name: 'Gemini 2.5 Flash Image',
      maker: 'Google',
      note: 'Quick and cheap.',
    },
    'black-forest-labs/flux.2-pro': {
      name: 'FLUX.2 Pro',
      maker: 'Black Forest Labs',
      note: 'Photo-real.',
    },
    'bytedance-seed/seedream-5-5': {
      name: 'Seedream 5.5',
      maker: 'ByteDance',
      note: 'Rich, painterly styles.',
    },
    'recraft/recraft-v4.1': {
      name: 'Recraft V4.1',
      maker: 'Recraft',
      note: 'Design, logos and illustration.',
    },
  },
  video: {
    'google/veo-3.1-fast': {
      name: 'Veo 3.1 Fast',
      maker: 'Google',
      note: 'The default: quick, with sound.',
    },
    'google/veo-3.1': {
      name: 'Veo 3.1',
      maker: 'Google',
      note: 'Best quality, slower and dearer.',
    },
    'google/veo-3.1-lite': {
      name: 'Veo 3.1 Lite',
      maker: 'Google',
      note: 'Cheapest.',
    },
  },
  voice: {
    'hexgrad/kokoro-82m': {
      name: 'Kokoro 82M',
      maker: 'hexgrad',
      note: 'The default: each assistant’s own voice.',
    },
    'google/gemini-3.8-flash-tts': {
      name: 'Gemini 3.8 Flash TTS',
      maker: 'Google',
      note: 'Expressive, many languages.',
      voice: 'Kore',
    },
    'deepgram/aura-2': {
      name: 'Aura 2',
      maker: 'Deepgram',
      note: 'Clear and quick.',
      voice: 'thalia',
    },
  },
} satisfies Record<MediaKind, Record<string, MediaModel>>

/** Each kind's default: the app's own job model. */
export const MEDIA_DEFAULTS = {
  image: MODELS.image,
  video: MODELS.video,
  voice: MODELS.speech,
} satisfies Record<MediaKind, string>

/** Whether `id` is one of the models the prompt box offers for `kind`. */
export const isMediaModel = (kind: MediaKind, id: string) =>
  Object.hasOwn(MEDIA_MODELS[kind], id)

/** An assistant's picks for `/image`, `/video` and `/voice`. */
export type MediaPicks = {
  imageModel?: string
  videoModel?: string
  voiceModel?: string
}

/** The model `kind` runs on for an assistant: its pick while still listed, else the default. */
export const mediaModelFor = (kind: MediaKind, picks: MediaPicks) => {
  const picked = picks[`${kind}Model`]
  return picked && isMediaModel(kind, picked) ? picked : MEDIA_DEFAULTS[kind]
}

/** The voice `model` speaks in for the assistant called `name`: its own on Kokoro, else the model's one voice. */
export const voiceOf = (model: string, name: string) => {
  const listed = (MEDIA_MODELS.voice as Partial<Record<string, MediaModel>>)[
    model
  ]
  return listed?.voice ?? voiceFor(name)
}

/** Whether `command` (`/image`, `/video` or `/voice` without the slash) makes media. */
export const isMediaKind = (command?: string): command is MediaKind =>
  command === 'image' || command === 'video' || command === 'voice'

/** A chat model the app offers, as the menus show it. `pictures: false` marks one that reads text only. */
export type ChatModel = {
  name: string
  maker: string
  note: string
  pictures?: false
}

/**
 * Chat models the app offers, by gateway id, all served by the Convex AI
 * gateway (docs.convex.dev/ai-gateway/models). Any other gateway id works
 * too, typed in by hand; the gateway refuses ids it doesn't serve.
 */
export const CHAT_MODELS = {
  'anthropic/claude-sonnet-5': {
    name: 'Claude Sonnet 5',
    maker: 'Anthropic',
    note: 'The default: fast and careful.',
  },
  'anthropic/claude-opus-5': {
    name: 'Claude Opus 5',
    maker: 'Anthropic',
    note: 'Deeper thinking, slower and dearer.',
  },
  'anthropic/claude-haiku-4.5': {
    name: 'Claude Haiku 4.5',
    maker: 'Anthropic',
    note: 'Quick and cheap, for simple work.',
  },
  'openai/gpt-5': {
    name: 'GPT-5',
    maker: 'OpenAI',
    note: 'OpenAI’s flagship.',
  },
  'openai/gpt-5-mini': {
    name: 'GPT-5 mini',
    maker: 'OpenAI',
    note: 'Smaller and faster.',
  },
  'google/gemini-2.5-pro': {
    name: 'Gemini 2.5 Pro',
    maker: 'Google',
    note: 'Long context, strong on documents.',
  },
  'google/gemini-2.5-flash': {
    name: 'Gemini 2.5 Flash',
    maker: 'Google',
    note: 'Fast and cheap.',
  },
  'deepseek/deepseek-v3.2': {
    name: 'DeepSeek V3.2',
    maker: 'DeepSeek',
    note: 'Open weights, good value. Reads text only.',
    pictures: false,
  },
  'x-ai/grok-4.7': { name: 'Grok 4.7', maker: 'xAI', note: 'xAI’s latest.' },
  'meta/muse-spark-1.3': {
    name: 'Muse Spark 1.3',
    maker: 'Meta',
    note: 'Meta’s Muse.',
  },
} satisfies Record<string, ChatModel>

export type ChatModelId = keyof typeof CHAT_MODELS

/** Whether `id` is one of the chat models the menus list. */
export const isListedModel = (id: string | undefined): id is ChatModelId => {
  return id !== undefined && Object.hasOwn(CHAT_MODELS, id)
}

/**
 * Why the chat model `id` can't take a picture, or undefined when it can.
 * Only the listed models are known: one typed in by hand is assumed to see
 * pictures, and the gateway refuses the reply if it doesn't.
 */
export const pictureRefusal = (id: string | undefined) => {
  const model = id ?? MODELS.chat
  if (!isListedModel(model)) return undefined
  const listed: ChatModel = CHAT_MODELS[model]
  return listed.pictures === false
    ? `${listed.name} can't see pictures. Pick another model for this chat, or send it without the picture.`
    : undefined
}

/** A gateway model id, `provider/model`, with an optional `~` for a rolling alias. */
export const MODEL_ID = /^~?[a-z0-9-]+\/[a-z0-9._:-]+$/i

/** The model's name when it's one we list or one of the app's own jobs uses, else its id. */
export const modelName = (id: string | undefined) => {
  const model = id ?? MODELS.chat
  if (isListedModel(model)) return CHAT_MODELS[model].name
  const job = (Object.keys(JOBS) as Array<keyof typeof JOBS>).find(
    (j) => MODELS[j] === model,
  )
  return job ? JOBS[job].model : model
}

/**
 * How hard an assistant works on one reply: the steps it may take, the bots
 * it may ask, and the model's reasoning effort. Medium unless picked.
 */
export const EFFORTS = {
  low: {
    name: 'Low',
    note: 'Quick answers, few steps.',
    steps: 4,
    botCalls: 2,
  },
  medium: {
    name: 'Medium',
    note: 'The default.',
    steps: 8,
    botCalls: 6,
  },
  high: {
    name: 'High',
    note: 'Thinks longer, more steps and bots.',
    steps: 20,
    botCalls: 12,
  },
} as const

export type Effort = keyof typeof EFFORTS
