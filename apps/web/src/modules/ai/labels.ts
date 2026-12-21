import type { ModelOption, Provider, PurposeStatus } from '@semestra/api-client'
import type { Message } from '@/app/extensions'
import type { AiPurpose } from '@/hooks/use-ai-status'
import { m } from '@/paraglide/messages'

export type ProviderKind = Provider['kind']
export type Capability = Provider['capabilities'][number]

export const CAPABILITIES: readonly Capability[] = [
  'chat',
  'tools',
  'vision',
  'structured',
  'embedding',
]

type KindInfo = {
  name: Message
  hint: Message
  needsKey: boolean
  needsBaseUrl: boolean
  /** The user picks the capabilities (endpoints and local models differ). */
  chooseCapabilities: boolean
  defaultCapabilities: readonly Capability[]
  baseUrlPlaceholder?: string
}

export const KIND_INFO: Record<ProviderKind, KindInfo> = {
  anthropic: {
    name: m.ai_kind_anthropic,
    hint: m.ai_kind_anthropic_hint,
    needsKey: true,
    needsBaseUrl: false,
    chooseCapabilities: false,
    defaultCapabilities: [],
  },
  openai: {
    name: m.ai_kind_openai,
    hint: m.ai_kind_openai_hint,
    needsKey: true,
    needsBaseUrl: false,
    chooseCapabilities: false,
    defaultCapabilities: [],
  },
  gemini: {
    name: m.ai_kind_gemini,
    hint: m.ai_kind_gemini_hint,
    needsKey: true,
    needsBaseUrl: false,
    chooseCapabilities: false,
    defaultCapabilities: [],
  },
  openai_compatible: {
    name: m.ai_kind_openai_compatible,
    hint: m.ai_kind_openai_compatible_hint,
    needsKey: false,
    needsBaseUrl: true,
    chooseCapabilities: true,
    defaultCapabilities: ['chat', 'tools'],
    baseUrlPlaceholder: 'https://api.deepseek.com/v1',
  },
  openai_responses: {
    name: m.ai_kind_openai_responses,
    hint: m.ai_kind_openai_responses_hint,
    needsKey: false,
    needsBaseUrl: true,
    chooseCapabilities: true,
    defaultCapabilities: ['chat', 'tools', 'structured'],
    baseUrlPlaceholder: 'https://api.openai.com/v1',
  },
  anthropic_compatible: {
    name: m.ai_kind_anthropic_compatible,
    hint: m.ai_kind_anthropic_compatible_hint,
    needsKey: false,
    needsBaseUrl: true,
    chooseCapabilities: true,
    defaultCapabilities: ['chat', 'tools'],
    baseUrlPlaceholder: 'https://api.deepseek.com/anthropic',
  },
  ollama: {
    name: m.ai_kind_ollama,
    hint: m.ai_kind_ollama_hint,
    needsKey: false,
    needsBaseUrl: true,
    chooseCapabilities: true,
    defaultCapabilities: ['chat', 'tools', 'structured', 'embedding'],
    baseUrlPlaceholder: 'http://localhost:11434',
  },
}

type ProviderError = NonNullable<PurposeStatus['provider_error']>

/**
 * Short badge words for the errors that say something about the provider itself (M06 §8): one
 * for each the server records on a provider (its `ProviderError`, so a new one fails to compile
 * until it has a word here). Looked up by any stored error code.
 */
export const PROVIDER_ERROR_LABEL: Partial<Record<string, Message>> = {
  'ai.invalid_key': m.ai_provider_status_invalid_key,
  'ai.out_of_credit': m.ai_provider_status_out_of_credit,
  'ai.provider_unreachable': m.ai_provider_status_unreachable,
  'ai.provider_error': m.ai_provider_status_provider_error,
} satisfies Record<ProviderError, Message>

/** What is wrong with a provider, as a sentence (M06 §8): said under the task that uses it. */
export const PROVIDER_PROBLEM: Partial<Record<string, Message>> = {
  'ai.invalid_key': m.ai_models_problem_invalid_key,
  'ai.out_of_credit': m.ai_models_problem_out_of_credit,
  'ai.provider_unreachable': m.ai_models_problem_unreachable,
  'ai.provider_error': m.ai_models_problem_provider_error,
} satisfies Record<ProviderError, Message>

export const PURPOSE_TITLES: Record<AiPurpose, Message> = {
  chat: m.ai_purpose_chat,
  extraction: m.ai_purpose_extraction,
  vision: m.ai_purpose_vision,
  ocr: m.ai_purpose_ocr,
  embedding: m.ai_purpose_embedding,
  title: m.ai_purpose_title,
}

export const PURPOSE_HINTS: Record<AiPurpose, Message> = {
  chat: m.ai_purpose_chat_hint,
  extraction: m.ai_purpose_extraction_hint,
  vision: m.ai_purpose_vision_hint,
  ocr: m.ai_purpose_ocr_hint,
  embedding: m.ai_purpose_embedding_hint,
  title: m.ai_purpose_title_hint,
}

/** Where a model stands among the server's own models of the same purpose (1 = lowest). */
export type LocalLevel = 1 | 2 | 3

/**
 * The models a self-hosted server runs itself: PaddleOCR (`local_ocr.MODELS`) and the embedding
 * presets (`local_embedding.PRESETS`). Sizes are the download from Hugging Face; speed and
 * accuracy only rank the models of one purpose against each other (measured 2026-10-28 and
 * 2026-11-04 on an Apple M3).
 */
export const LOCAL_MODELS: Record<
  string,
  { bytes: number; speed: LocalLevel; accuracy: LocalLevel }
> = {
  'PP-OCRv6_tiny': { bytes: 6_700_000, speed: 3, accuracy: 1 },
  'PP-OCRv5_mobile': { bytes: 21_500_000, speed: 3, accuracy: 1 },
  'PP-OCRv6_small': { bytes: 31_700_000, speed: 2, accuracy: 2 },
  'PP-OCRv6_medium': { bytes: 139_300_000, speed: 1, accuracy: 3 },
  'PP-OCRv5_server': { bytes: 172_800_000, speed: 1, accuracy: 2 },
  'multilingual-e5-small': { bytes: 135_000_000, speed: 3, accuracy: 1 },
  'bge-m3': { bytes: 587_000_000, speed: 2, accuracy: 2 },
  'qwen3-embedding-0.6b': { bytes: 1_200_000_000, speed: 1, accuracy: 3 },
}

export const CAPABILITY_TITLES: Record<Capability, Message> = {
  chat: m.ai_capability_chat,
  tools: m.ai_capability_tools,
  vision: m.ai_capability_vision,
  structured: m.ai_capability_structured,
  embedding: m.ai_capability_embedding,
}

/** The capability a provider needs to serve a purpose (mirrors the backend's PURPOSE_NEEDS). */
const PURPOSE_NEEDS: Record<AiPurpose, Capability> = {
  chat: 'chat',
  extraction: 'chat',
  vision: 'vision',
  ocr: 'vision',
  embedding: 'embedding',
  title: 'chat',
}

/**
 * Whether a listed model can serve a purpose by what it produces: text for every purpose but
 * embedding. A model nothing is known about stays (a self-hosted endpoint, a new model).
 */
export function fitsPurpose(item: ModelOption, purpose: AiPurpose): boolean {
  const wanted = purpose === 'embedding' ? 'embedding' : 'text'
  return item.kind == null || item.kind === wanted
}

export function canServe(provider: Provider, purpose: AiPurpose): boolean {
  return provider.enabled && provider.capabilities.includes(PURPOSE_NEEDS[purpose])
}
