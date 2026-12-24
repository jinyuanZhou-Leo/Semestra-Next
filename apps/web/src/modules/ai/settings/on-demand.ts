import { preloadableNamed } from '@/app/extensions'

// The dialogs of the AI settings, whose code loads on hover (CLAUDE.md, click-only code).

export const LocalModelsDialog = preloadableNamed(
  () => import('./LocalModelsDialog'),
  'LocalModelsDialog',
)

export const OutputLimitsDialog = preloadableNamed(
  () => import('./OutputLimitsDialog'),
  'OutputLimitsDialog',
)
