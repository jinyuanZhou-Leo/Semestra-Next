import { useQuery } from '@tanstack/react-query'
import { useParams, useRouter } from '@tanstack/react-router'
import { ExternalLink } from 'lucide-react'
import { usePhone } from '@/app/device'
import { docsUrl } from '@/lib/docs'
import { formatDate, formatDateTime } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { SettingRow, SettingsBlock, SettingsGroup } from '@/app/settings'
import { useUiPref } from '@/app/ui-pref'
import { TOUR_DONE_KEY } from '@/modules/academics/tour-done'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/ui/accordion'
import { Button } from '@/ui/button'
import { EARLIER_VERSIONS, aboutReleasesOptions } from './release-notes'
import { ReleaseNotes } from './ReleaseNotes'

const REPOSITORY_URL = 'https://github.com/jinyuanZhou-Leo/Semestra-Next'

export default function AboutSettings() {
  const { data: releases = [] } = useQuery(aboutReleasesOptions())
  const current = releases.find((release) => release.version === SEMESTRA_VERSION)
  const earlier = releases.filter((release) => release !== current).slice(0, EARLIER_VERSIONS)
  const docsHome = docsUrl()
  const router = useRouter()
  const [, setTourDone] = useUiPref<boolean | null>(TOUR_DONE_KEY, null)
  const { programId } = useParams({ strict: false })
  // The tour is about a computer's sidebar and cards.
  const showsTour = !usePhone()

  return (
    <div className="space-y-6">
      <SettingsGroup>
        <SettingRow
          searchId="version"
          label={m.settings_about_version()}
          labelId="about-version"
          description={
            current ? m.settings_about_released({ date: formatDate(current.date) }) : undefined
          }
        >
          <span aria-labelledby="about-version" data-testid="app-version" className="text-sm">
            {SEMESTRA_VERSION}
          </span>
        </SettingRow>
        <SettingRow
          searchId="build-time"
          label={m.settings_about_build_time()}
          labelId="about-build"
        >
          <time dateTime={SEMESTRA_BUILD_TIME} aria-labelledby="about-build" className="text-sm">
            {formatDateTime(SEMESTRA_BUILD_TIME)}
          </time>
        </SettingRow>
        <SettingRow
          searchId="docs"
          label={m.settings_about_docs()}
          labelId="about-docs"
          description={m.settings_about_docs_note()}
        >
          <Button
            variant="link"
            nativeButton={false}
            // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the children label it
            render={<a href={docsHome} target="_blank" rel="noreferrer noopener" />}
          >
            {m.settings_about_docs_link()}
            <ExternalLink aria-hidden />
          </Button>
        </SettingRow>
        {showsTour ? (
          <SettingRow searchId="tour" label={m.settings_about_tour()} labelId="about-tour">
            <Button
              variant="outline"
              size="sm"
              aria-describedby="about-tour"
              onClick={() => {
                // Closes the settings too. Today has the cards the tour points at.
                const href = programId ? `/p/${programId}/today` : '/'
                void router.navigate({ href }).then(() => setTourDone(false))
              }}
            >
              {m.settings_about_tour_start()}
            </Button>
          </SettingRow>
        ) : null}
        <SettingRow
          searchId="source"
          label={m.settings_about_source()}
          labelId="about-source"
          description={m.settings_about_license_note()}
        >
          <Button
            variant="link"
            nativeButton={false}
            // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the children label it
            render={<a href={REPOSITORY_URL} target="_blank" rel="noreferrer noopener" />}
          >
            GitHub
            <ExternalLink aria-hidden />
          </Button>
        </SettingRow>
      </SettingsGroup>

      {current ? (
        <SettingsBlock title={m.settings_about_this_version({ version: current.version })}>
          <ReleaseNotes release={current} className="rounded-2xl border p-4" />
        </SettingsBlock>
      ) : null}

      {earlier.length > 0 ? (
        <SettingsBlock
          title={m.settings_about_earlier()}
          action={
            <Button
              variant="link"
              size="sm"
              nativeButton={false}
              // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the children label it
              render={<a href={docsUrl('changelog')} target="_blank" rel="noreferrer noopener" />}
            >
              {m.settings_about_changelog()}
              <ExternalLink aria-hidden />
            </Button>
          }
        >
          <Accordion>
            {earlier.map((release) => (
              <AccordionItem key={release.version} value={release.version}>
                <AccordionTrigger>
                  <span>
                    {release.version}
                    <span className="ml-2 font-normal text-muted-foreground">
                      {formatDate(release.date)}
                    </span>
                  </span>
                </AccordionTrigger>
                <AccordionContent>
                  <ReleaseNotes release={release} />
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </SettingsBlock>
      ) : null}
    </div>
  )
}
