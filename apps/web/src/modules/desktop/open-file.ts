import type { ItemOut } from '@semestra/api-client'
import { toast } from 'sonner'
import { desktopApp } from '@/lib/desktop'
import { contentUrl } from '@/modules/files/queries'
import { m } from '@/paraglide/messages'

/** The extensions the server adds to a name without one (a title), for the kinds that have it. */
const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'image/png': 'png',
  'image/jpeg': 'jpg',
}

function extension({ display_name: name, mime_type: mime }: ItemOut): string | undefined {
  return name.includes('.') ? name.split('.').at(-1)?.toLowerCase() : EXTENSIONS[mime ?? '']
}

/** Whether the desktop app opens the file in the app this computer has for it (M07 §6.1). */
export function opensElsewhere(item: ItemOut): boolean {
  const opens = desktopApp()?.files?.opens ?? []
  return item.kind === 'file' && opens.includes(extension(item) ?? '')
}

export async function openElsewhere(item: ItemOut): Promise<void> {
  const opened = await desktopApp()
    ?.files?.open(contentUrl(item.id, 'attachment'))
    .catch(() => false)
  if (!opened) toast.error(m.desktop_open_failed())
}
