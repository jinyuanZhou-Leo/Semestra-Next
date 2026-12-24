/**
 * Whether a dialog keeps the user from the page. Then nothing from outside it (a menu command, a
 * clicked notification, another window) moves the page: it would take away what is being filled in.
 */
export const inDialog = () =>
  document.querySelector(
    ':is([data-slot=dialog-content], [data-slot=alert-dialog-content], [data-slot=sheet-content])[data-open]',
  ) !== null
