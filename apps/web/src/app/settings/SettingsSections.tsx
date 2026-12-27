import { createContext, use, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type {
  Scope,
  SettingsGroup,
  SettingsLevel,
  SettingsSectionContribution,
} from '../extensions'
import { PluginBoundary } from '@/app/host/PluginBoundary'
import { useModules, useSettingsSections } from '../registry'
import { groupOf, isNavigable } from './groups'
import { NamespaceForm } from './NamespaceForm'
import { SearchSectionContext } from './rows'
import { SaveIndicator, type SectionStatus, SectionStatusContext } from './status'

/**
 * Where the pane's title leaves room for the save status and action of a section without a
 * heading, so the section starts right under the title.
 */
export const PaneAsideContext = createContext<HTMLElement | null>(null)

const SlotContext = createContext<HTMLElement | null>(null)
/**
 * Puts its children at the right end of the section's header, e.g. the "Add" button of the
 * section's table (the entry point for new entries sits above the table, not in its last row).
 */
export function SectionAction({ children }: { children: ReactNode }) {
  const slot = use(SlotContext)
  return slot ? createPortal(children, slot) : null
}

/** One section: title, description, save status and its content (M11 §5.1). */
export function SectionFrame({
  section,
  scope,
  titleHidden,
}: {
  section: SettingsSectionContribution
  scope?: Scope
  /** No heading: the pane's title names the section (`untitled`, shown in its group). */
  titleHidden?: boolean
}) {
  const [status, setStatus] = useState<SectionStatus>({ status: 'idle' })
  const headingId = `settings-${section.id}-title`
  const Custom = section.component
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const pane = use(PaneAsideContext)
  const aside = (
    <div className="flex shrink-0 items-center gap-3">
      <SaveIndicator {...status} />
      <div ref={setSlot} className="flex items-center gap-2 empty:hidden" />
    </div>
  )
  return (
    <section
      id={section.id}
      data-settings-section={section.id}
      aria-label={titleHidden ? section.title() : undefined}
      aria-labelledby={titleHidden ? undefined : headingId}
      // A custom section that renders nothing (nothing to set on this server) is left out.
      className="scroll-mt-6 space-y-4 has-[>div:empty]:hidden"
    >
      {titleHidden && pane ? (
        createPortal(aside, pane)
      ) : (
        <header className="flex items-start justify-between gap-4">
          <div>
            {titleHidden ? null : (
              <h2 id={headingId} className="font-heading text-base font-medium">
                {section.title()}
              </h2>
            )}
            {section.description ? (
              <p className="text-sm text-muted-foreground">{section.description()}</p>
            ) : null}
          </div>
          {aside}
        </header>
      )}
      <SlotContext value={slot}>
        {/* Rows with a `searchId` become `#<section>.<row>`, what a search result opens. */}
        <SearchSectionContext value={section.id}>
          <SectionStatusContext value={setStatus}>
            <div className="space-y-6">
              {section.namespace !== undefined ? (
                <NamespaceForm
                  namespace={section.namespace}
                  level={section.level}
                  scope={scope}
                  fields={section.fields}
                />
              ) : Custom ? (
                // A failure (its code not loading) stays in the section, with a retry.
                <PluginBoundary compact fallback={null}>
                  <Custom scope={scope} />
                </PluginBoundary>
              ) : null}
            </div>
          </SectionStatusContext>
        </SearchSectionContext>
      </SlotContext>
    </section>
  )
}

/**
 * Sections of one level, stacked, optionally only those of one group (M00 §4.4, M11 §5.1).
 * The settings pages use the group filter; tests and embeds can render a whole level.
 */
export function SettingsSections({
  level,
  scope,
  group,
}: {
  level: SettingsLevel
  scope?: Scope
  group?: SettingsGroup
}) {
  const sections = useSettingsSections(level).filter(
    (section) => isNavigable(section) && (group === undefined || groupOf(section) === group),
  )
  return (
    <div className="space-y-8">
      {sections.map((section) => (
        <SectionFrame
          key={section.id}
          section={section}
          scope={scope}
          titleHidden={group !== undefined && section.untitled === true}
        />
      ))}
    </div>
  )
}

/** The account-level sections of one plugin, for the plugin's own page (M10). */
export function PluginSettingsSections({ pluginId }: { pluginId: string }) {
  const sections = useModules()
    .flatMap((module) => module.settingsSections ?? [])
    .filter((section) => section.level === 'account' && section.pluginId === pluginId)
    .sort((a, b) => a.order - b.order)
  return (
    <div className="space-y-8">
      {sections.map((section) => (
        <SectionFrame key={section.id} section={section} />
      ))}
    </div>
  )
}
