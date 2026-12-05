// The release tests used one long page. Follow the current task routes and open disclosures
// before interacting so hidden controls cannot accidentally satisfy a browser assertion. Transaction dialogs are not
// opened here: the app opens them itself when a request starts, and element clicks reach them either way.
export async function reveal(evaluate, selector) {
  await evaluate(`(async () => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return;
    const page = el.closest('[data-page]');
    if (page?.hidden) {
      location.hash = page.dataset.page;
      await new Promise(resolve => window.addEventListener('hashchange', resolve, { once: true }));
    }
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (node.tagName === 'DETAILS') node.open = true;
      // UX-05: Activity sources are tabs; select the tab that shows a hidden panel.
      if (node.hidden && node.getAttribute('role') === 'tabpanel') document.querySelector(\`[aria-controls="\${node.id}"]\`)?.click();
    }
  })()`);
}

/**
 * UX-05: transaction panels are dialogs. A screenshot of an element inside a closed dialog opens that dialog first (as the
 * user would see it) and `afterShot` closes it again; a dialog that was already open is left as it is.
 */
export async function revealForShot(evaluate, selector) {
  await reveal(evaluate, selector);
  await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const dialog = el?.closest('dialog');
    if (dialog && !dialog.open) { dialog.dataset.shotOpened = 'true'; dialog.showModal(); }
  })()`);
}
export async function afterShot(evaluate) {
  await evaluate(`document.querySelectorAll('dialog[data-shot-opened]').forEach(d => { delete d.dataset.shotOpened; d.close(); })`);
}
