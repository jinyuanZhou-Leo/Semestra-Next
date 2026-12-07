import type { ComponentProps } from 'react'
import { preloadable } from '@/app/extensions'
import type { PdfThumbnails } from './PdfThumbnails'

/** The thumbnails of a PDF, loaded with pdf.js (`LazyPdfViewer`), on first use. */
export const LazyPdfThumbnails = preloadable<ComponentProps<typeof PdfThumbnails>>(() =>
  import('./PdfThumbnails').then((mod) => ({ default: mod.PdfThumbnails })),
)
