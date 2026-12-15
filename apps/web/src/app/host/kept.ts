/**
 * Reads of the host kept between visits (`app/kept-queries.ts`), set up at startup before any of
 * them runs: what the signed-in layout reads before the module registry has loaded. The account
 * is among them, so a page opened again shows before the server has confirmed the session.
 * Modules name their own in their manifest (`keptQueries`).
 */
export const HOST_KEPT_QUERIES = [
  'accountProfileGet',
  'settingsPreferenceGet',
  'pluginsCatalogList',
  'settingsValueGet',
  'layoutsNavGet',
  'layoutsBoardGet',
  'layoutsCardGetSettings',
] as const
