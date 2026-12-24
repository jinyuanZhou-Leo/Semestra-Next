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
 * What the errors that say something about the provider itself (M06 §8) are called: one for each
 * the server records on a provider (its `ProviderError`, so a new one fails to compile until it
 * has both). `label` is the short badge word, `problem` the sentence under a task that uses the
 * provider. Looked up by any stored error code.
 */
export const PROVIDER_ERROR: Partial<Record<string, { label: Message; problem: Message }>> = {
  'ai.invalid_key': {
    label: m.ai_provider_status_invalid_key,
    problem: m.ai_models_problem_invalid_key,
  },
  'ai.out_of_credit': {
    label: m.ai_provider_status_out_of_credit,
    problem: m.ai_models_problem_out_of_credit,
  },
  'ai.provider_unreachable': {
    label: m.ai_provider_status_unreachable,
    problem: m.ai_models_problem_unreachable,
  },
  'ai.provider_error': {
    label: m.ai_provider_status_provider_error,
    problem: m.ai_models_problem_provider_error,
  },
} satisfies Record<ProviderError, { label: Message; problem: Message }>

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

/** The tasks always on the models page; the others are under "More" until changed. */
export const EVERYDAY_PURPOSES: ReadonlySet<AiPurpose> = new Set([
  'chat',
  'extraction',
  'embedding',
])

/**
 * The models Semestra runs itself: PaddleOCR (`local_ocr.MODELS`) and the embedding presets
 * (`local_embedding.PRESETS`), named by what sets each apart from the other of its purpose.
 * `bytes` is the download.
 */
export const LOCAL_MODELS: Record<
  string,
  { name: Message; hint: Message; product: string; bytes: number }
> = {
  'multilingual-e5-small': {
    name: m.ai_local_e5,
    hint: m.ai_local_e5_hint,
    product: 'e5-small',
    bytes: 132_439_008,
  },
  'qwen3-embedding-0.6b': {
    name: m.ai_local_qwen3,
    hint: m.ai_local_qwen3_hint,
    product: 'Qwen3 Embedding 0.6B',
    bytes: 639_150_592,
  },
  'PP-OCRv6_small': {
    name: m.ai_local_ocr_small,
    hint: m.ai_local_ocr_small_hint,
    product: 'PP-OCRv6 small',
    bytes: 31_700_000,
  },
  'PP-OCRv6_medium': {
    name: m.ai_local_ocr_medium,
    hint: m.ai_local_ocr_medium_hint,
    product: 'PP-OCRv6 medium',
    bytes: 139_300_000,
  },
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
