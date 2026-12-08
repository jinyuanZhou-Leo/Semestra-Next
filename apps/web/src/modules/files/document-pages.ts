import { filesDocumentRead } from '@semestra/api-client'

/** Pages read per request; the document is read in these runs as the reader reaches them. */
export const CHUNK = 30

/** One run of the text the pipeline read from a file (`DocumentText`, the find field). */
export function chunkOptions(itemId: string, chunk: number) {
  return {
    queryKey: ['files', 'document-text', itemId, chunk],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const { data } = await filesDocumentRead({
        path: { item_id: itemId },
        query: { page_from: chunk * CHUNK + 1, page_to: (chunk + 1) * CHUNK },
        signal,
        throwOnError: true,
      })
      return data
    },
    staleTime: Infinity,
  }
}
