import { presetOptions } from '../presets'
import { DEFAULT_PRESET } from './scale-preset'

/** The grade scale chosen on the Program form, by name (the end of onboarding). */
export default function ScalePresetSummary({ value }: { value: unknown }) {
  return presetOptions([typeof value === 'string' ? value : DEFAULT_PRESET])[0]?.label
}
