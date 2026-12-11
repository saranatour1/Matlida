import type { FilePart, ImagePart, ModelMessage, TextPart } from 'ai'

/** Attachments a message can carry: pictures and PDFs, 5 at most, 10 MB each. */
export const MAX_FILES = 5
export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const ATTACHABLE = 'image/*,application/pdf'
/**
 * PDFs in one message, together. Pictures go to the gateway by URL, but each
 * PDF is downloaded and sent inline on every step of the reply, so more than
 * one PDF's worth runs the reply past the 64 MB a Convex action gets.
 */
export const MAX_PDF_BYTES = MAX_FILE_BYTES

/**
 * Pictures and PDFs only. They're also never markdown or audio, which the
 * hourly `commands.sweepFiles` deletes when no command points to them.
 */
export const attachable = (type?: string) =>
  !!type && (type.startsWith('image/') || type === 'application/pdf')

/** Whether `part` is a picture: a file part with an image type, or an `image` part saved before those were deprecated. */
const isPicture = (part: FilePart | ImagePart) =>
  part.type === 'image' || part.mediaType.startsWith('image/')

const noteFor = (part: FilePart | ImagePart): TextPart => ({
  type: 'text',
  text: isPicture(part)
    ? '[picture attached earlier]'
    : `[${part.type === 'file' ? (part.filename ?? part.mediaType) : 'file'} attached earlier]`,
})

/**
 * The message being answered, with any `image` part saved before they were
 * deprecated sent as a `file` part, as the AI SDK now wants.
 */
export const imagesAsFiles = (message: ModelMessage): ModelMessage => {
  if (message.role !== 'user' || typeof message.content === 'string') {
    return message
  }
  return {
    ...message,
    content: message.content.map((part) =>
      part.type === 'image'
        ? {
            type: 'file',
            data: part.image,
            mediaType: part.mediaType ?? 'image/*',
          }
        : part,
    ),
  }
}

/**
 * An older message as the model reads it again: pictures and files left as
 * notes, and the assistant's reasoning left out. Each step of each reply
 * would download and encode attachments again, and a 10 MB PDF pushes a
 * reply past the 64 MB a Convex action gets. Reasoning is needed back only
 * within the reply that made it, and an earlier reply's was most of a long
 * chat's request. An assistant message that only reasoned is left out.
 */
export const forHistory = (message: ModelMessage): Array<ModelMessage> => {
  if (typeof message.content === 'string') return [message]
  if (message.role === 'user') {
    return [
      {
        ...message,
        content: message.content.map((part) =>
          part.type === 'text' ? part : noteFor(part),
        ),
      },
    ]
  }
  if (message.role === 'assistant') {
    const content = message.content.flatMap((part) => {
      if (part.type === 'reasoning') return []
      return part.type === 'file' ? [noteFor(part)] : [part]
    })
    return content.length ? [{ ...message, content }] : []
  }
  return [message]
}
