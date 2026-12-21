import { useQuery } from '@tanstack/react-query'
import { ExternalLink, School } from 'lucide-react'
import type { CourseInfoRowProps } from '@/modules/academics/types'
import { m } from '@/paraglide/messages'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { courseLinkOptions } from '../course-info'
import { externalLabel } from '../external'
import { useProviderName, useProviderUis } from '../providers'

/** On the course info card of a linked course: one line with the platform and its course, linked. */
export default function CourseInfoLms({ courseId, Row }: CourseInfoRowProps) {
  const link = useQuery(courseLinkOptions(courseId)).data?.link
  const providerName = useProviderName(link?.provider)
  const Logo = useProviderUis().get(link?.provider ?? '')?.logo ?? School
  if (!link) return null
  const provider = providerName ?? link.provider
  const label = externalLabel({ code: link.external_code, name: link.external_name ?? '' })
  return (
    <Row label={m.lms_course_info_label()}>
      <span className="flex min-w-0 items-center gap-1.5">
        <Tooltip>
          <TooltipTrigger render={<span className="flex shrink-0 text-muted-foreground" />}>
            <Logo aria-hidden className="size-4" />
            <span className="sr-only">{provider}</span>
          </TooltipTrigger>
          <TooltipContent>{provider}</TooltipContent>
        </Tooltip>
        {link.web_url ? (
          <a
            href={link.web_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-w-0 items-center gap-1 text-primary hover:underline"
          >
            <span className="truncate">{label}</span>
            <ExternalLink aria-hidden className="size-3 shrink-0" />
          </a>
        ) : (
          <span className="truncate">{label}</span>
        )}
      </span>
    </Row>
  )
}
