import { layoutsNavGetOptions } from '@semestra/api-client/react-query'
import type { ScopeKind } from '../extensions'

/** The board page every scope opens on; it cannot be hidden. */
export const OVERVIEW_PAGE = 'overview'

/** A scope kind's page order and hidden pages (M10 §5.1), which route loaders fetch early. */
export function navOptions(kind: ScopeKind) {
  return layoutsNavGetOptions({ path: { scope_type: kind } })
}
