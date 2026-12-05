// Transaction dialogs (desktop) and bottom sheets (≤ 760 px) on the native <dialog> element.
//
// A dialog stays where it is in the DOM, so the panel's delegated click handlers and element IDs keep working; showModal()
// puts it in the top layer, makes the rest of the page inert and gives Escape for free. Closing a dialog only hides it:
// a transaction that is being prepared, awaiting the wallet or pending keeps running, and its panel offers to show it
// again. The dialog never opens over a page that is not visible, because the inert page would then trap the user.

import { esc } from '../lib/render.js';
import { icon } from './ui.js';

/** Header markup shared by every flow dialog: grabber (sheets only), title and a close button. */
export const dialogHead = (titleId, title) => `<div class="dialog-grabber" aria-hidden="true"></div>
  <div class="dialog-head"><h2 id="${titleId}">${esc(title)}</h2>
    <button type="button" class="icon-btn" data-dialog-close aria-label="Close">${icon.x}</button></div>`;

function visible(dialog) {
  if (!dialog.isConnected) return false;
  for (let node = dialog.parentElement; node; node = node.parentElement) {
    if (node.hidden) return false;
    if (node.tagName === 'DETAILS' && !node.open) node.open = true;
  }
  return true;
}

/**
 * Wires one dialog. `onClose` runs after any close (button, Escape, backdrop or programmatic). Returns open/close helpers;
 * `open(opener)` remembers the element focus returns to.
 */
export function bindDialog(dialog, { onClose } = {}) {
  let opener = null;
  function close() {
    if (!dialog.open) return;
    dialog.close();
  }
  dialog.addEventListener('close', () => {
    onClose?.();
    const target = opener;
    opener = null;
    if (target?.isConnected && !target.closest('[hidden]')) target.focus({ preventScroll: true });
  });
  dialog.addEventListener('click', event => {
    if (event.target.closest('[data-dialog-close]')) return close();
    // A click on the backdrop lands on the dialog element itself, outside its content box.
    if (event.target === dialog) {
      const r = dialog.getBoundingClientRect();
      const inside = event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
      if (!inside) close();
    }
  });
  return {
    open(from = document.activeElement) {
      if (dialog.open || !visible(dialog)) return false;
      opener = from instanceof HTMLElement && !dialog.contains(from) ? from : opener;
      if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
      dialog.showModal();
      // Focus the dialog itself: the title is read first and Tab then reaches the close button and the actions.
      dialog.focus({ preventScroll: true });
      return true;
    },
    close,
    get isOpen() { return dialog.open; },
    /** After a re-render replaced the focused element, keep focus inside the open dialog. */
    keepFocus() {
      if (dialog.open && !dialog.contains(document.activeElement)) {
        const target = dialog.querySelector('[data-autofocus]:not([disabled]), .btn-primary:not([disabled])') ?? dialog;
        if (target === dialog && !dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
        target.focus({ preventScroll: true });
      }
    },
  };
}

/** Statuses at which a panel's dialog is brought forward again, even after the user closed it. */
export const SHOW_ON = new Set(['preparing', 'ready', 'rejected', 'error', 'success', 'revert', 'unknown', 'replaced', 'cancelled', 'reorg']);

/** Closes every open flow dialog (used when the route changes to another page). */
export function closeAll(root = document) {
  for (const dialog of root.querySelectorAll('dialog.flow-dialog[open]')) dialog.close();
}
