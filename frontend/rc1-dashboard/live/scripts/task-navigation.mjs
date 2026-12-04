// The release tests used one long page. Follow the current task routes and open disclosures
// before interacting so hidden controls cannot accidentally satisfy a browser assertion.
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
    }
  })()`);
}
