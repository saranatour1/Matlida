import { expect, test } from 'vitest'
import { CHAT_MODELS, MODELS, isListedModel, modelName } from '../../lib/models'

test('chat models are looked up by id, and anything else shows its id', () => {
  expect(isListedModel(MODELS.chat)).toBe(true)
  expect(modelName(undefined)).toBe(CHAT_MODELS[MODELS.chat].name)
  expect(modelName('x-ai/grok-4.7')).toBe('Grok 4.7')
  expect(modelName('mistralai/mistral-large')).toBe('mistralai/mistral-large')
  // The app's own models, like the call's, go by the names the Models page uses.
  expect(modelName(MODELS.quickVoice)).toBe('Claude Haiku 5.5')
  expect(modelName(MODELS.audioChat)).toBe('GPT Audio mini')
  // Only the map's own keys count, not what every object inherits.
  expect(isListedModel('constructor')).toBe(false)
  expect(isListedModel(undefined)).toBe(false)
})
