import type { AiProviderListResponse, AiStatusGetResponse } from '@semestra/api-client'
import { aiProviderListOptions } from '@semestra/api-client/react-query'
import { BarChart3, Boxes, HardDriveDownload, KeyRound, Sparkles, Wallet } from 'lucide-react'
import { defineModule, preloadable } from '@/app/extensions'
import { ONBOARDING_STEPS, type OnboardingStep } from '@/modules/academics/types'
import { m } from '@/paraglide/messages'
import { aiStatusOptions } from '@/hooks/use-ai-status'
import { AI_QUERIES, USAGE_LIMIT_NAMESPACE, settingsPrefetch } from './queries'

const EVENTS = [
  'ai.provider.created',
  'ai.provider.updated',
  'ai.provider.deleted',
  'ai.assignment.updated',
  'ai.usage.limit_reached',
  'ai.local_ocr.downloaded',
  'ai.local_embedding.downloaded',
  'ai.local_model.deleted',
] as const

const settings = () => import('./settings/sections')
/** The rows settings search finds in the sections, loaded when the search box is focused. */
const searchRows = () => import('./settings/search')

const onboardingSteps: readonly OnboardingStep[] = [
  {
    id: 'ai.connect',
    order: 100,
    icon: KeyRound,
    title: m.ai_onboarding_title,
    description: m.ai_onboarding_body,
    component: preloadable(() => import('./onboarding/ConnectAiStep')),
    summary: preloadable(() => import('./onboarding/AiSummary')),
    status: {
      queries: () => [aiStatusOptions(), aiProviderListOptions()],
      // Left out where the server's own models already serve AI; local OCR or embedding don't count.
      read: ([status, providers]) => {
        const purposes = (status as AiStatusGetResponse).items
        return {
          offered:
            (providers as AiProviderListResponse).items.length > 0 ||
            !purposes.some((p) => p.available && p.source === 'instance'),
          provides: purposes.filter((p) => p.available).map((p) => `ai.${p.purpose}`),
        }
      },
    },
  },
]

/**
 * M06 AI 接入层: the user's providers (BYOK), the model for each purpose and usage. Other
 * modules gate their AI entry points with `<AiRequired>` and `useAiStatus` (global, M06 §7).
 */
export default defineModule({
  id: 'ai',
  kind: 'core',
  name: m.ai_name,
  description: m.ai_description,
  icon: Sparkles,
  settingsSections: [
    {
      id: 'ai-providers',
      level: 'account',
      group: 'ai-models',
      title: m.ai_settings_providers,
      description: m.ai_settings_providers_description,
      icon: KeyRound,
      order: 10,
      component: preloadable(() => settings().then((s) => ({ default: s.ProvidersSection }))),
      // The user's providers: found by the section's title.
      search: null,
      prefetch: settingsPrefetch.providers,
    },
    {
      id: 'ai-models',
      level: 'account',
      group: 'ai-models',
      title: m.ai_settings_models,
      description: m.ai_settings_models_description,
      icon: Boxes,
      order: 11,
      component: preloadable(() => settings().then((s) => ({ default: s.ModelsSection }))),
      search: () => searchRows().then((s) => s.models),
      prefetch: settingsPrefetch.models,
    },
    {
      id: 'local-models',
      level: 'account',
      group: 'ai-models',
      title: m.ai_local_models_title,
      icon: HardDriveDownload,
      order: 12,
      component: preloadable(() => settings().then((s) => ({ default: s.LocalModelsSection }))),
      search: () => searchRows().then((s) => s.localModels),
      // Servers that run no models have nothing to set here.
      available: (_scope, queryClient) => searchRows().then((s) => s.hasLocalModels(queryClient)),
      prefetch: settingsPrefetch.localModels,
    },
    {
      id: 'ai-usage',
      level: 'account',
      group: 'ai-usage',
      title: m.ai_settings_usage,
      description: m.ai_settings_usage_description,
      icon: BarChart3,
      order: 12,
      component: preloadable(() => settings().then((s) => ({ default: s.UsageSection }))),
      // Figures, found by the section's title.
      search: null,
      prefetch: settingsPrefetch.usage,
    },
    {
      id: 'ai-budget',
      level: 'account',
      group: 'ai-usage',
      title: m.ai_settings_budget,
      description: m.ai_settings_budget_description,
      icon: Wallet,
      // The limit comes before the numbers it caps.
      order: 11.5,
      component: preloadable(() => settings().then((s) => ({ default: s.BudgetSection }))),
      search: () => searchRows().then((s) => s.budget),
      prefetch: settingsPrefetch.status,
    },
  ],
  extensions: { [ONBOARDING_STEPS]: onboardingSteps },
  statusItems: [
    {
      id: 'ai.usage_limit',
      order: 90,
      load: () => import('./usage-line').then((line) => line.useUsageLimitLine),
    },
  ],
  jobKinds: [
    { kind: 'ai.local_ocr.download', title: m.ai_job_local_ocr_download },
    { kind: 'ai.local_embedding.download', title: m.ai_job_local_embedding_download },
  ],
  uiPrefPrefixes: ['ai.'],
  realtimeInvalidations: {
    ...Object.fromEntries(EVENTS.map((event) => [event, AI_QUERIES])),
    // The monthly limit, changed in another tab: whether background AI is paused.
    'settings.values.updated': [
      (data) => (data.namespace === USAGE_LIMIT_NAMESPACE ? ['aiStatusGet'] : []),
    ],
  },
})
