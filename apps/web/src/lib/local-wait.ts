/**
 * How long the app holds a screen or a decision for something it would rather have first before
 * going on without it: IndexedDB and the copies kept in it, a settings group's code and data, a
 * page's cards, a card's extra rows, a status panel's data, a settings search check. One cap for
 * every such wait, so a slow device or network behaves the same everywhere; what arrives later
 * still shows (a skeleton, a spinner, the section heading).
 */
export const LOCAL_WAIT_MS = 1000
