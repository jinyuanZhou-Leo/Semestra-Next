import { m } from '@/paraglide/messages'
import { presetOf, presetOptions } from '../presets'
import { useGradingScale, useScalePresets } from '../queries'

/** The Program's grade scale by name (the end of onboarding). */
export default function ScalePresetSummary({ programId }: { programId: string }) {
  const scale = useGradingScale(programId).data
  const presets = useScalePresets().data?.items
  if (!scale || !presets) return null
  const preset = presetOf(scale, presets)
  return ` · ${preset ? presetOptions([preset])[0]!.label : m.grading_preset_modified()}`
}
