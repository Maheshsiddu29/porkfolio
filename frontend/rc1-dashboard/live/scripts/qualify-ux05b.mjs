// UX-05B release qualification: widths, keyboard, dialogs and accessible names. Run: npm run qualify:ux05b [-- --only=widths]
//
// Fork mode (anvil fork of Ethereum Sepolia; the injected test wallet is an impersonated fork account, nothing reaches a
// public network). Sections:
//   widths     every page at 1440, 1024, 820, 390 and 320 px with a connected LP account: no horizontal overflow, nothing
//              wider than its panel, full-page screenshots; deposit and withdraw sheets at 320 px
//   keyboard   real key events (CDP Input): skip link, Tab order with a visible focus indicator on every stop, navigation by
//              Enter, Activity tabs by arrow keys, strategy radios by arrow keys, slippage disclosure by Enter
//   dialogs    deposit, withdraw and swap review opened by keyboard: focus moves into the dialog, Tab never leaves it,
//              Escape closes it, focus returns to the button that opened it; the close button works by keyboard
//   names      the accessibility tree of every page and open dialog: no unnamed control, every form field labelled, no
//              duplicate IDs
// Output: cache/ux05b/qualify (results.json and screenshots).
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { startHarness, root } from './harness.mjs';

const primary = 'https://ethereum-sepolia-rpc.publicnode.com';
const secondary = 'https://sepolia.gateway.tenderly.co';
const publicLp = '0xac0a549a286bb3b1037e66a026847c35fc1d6e36';
const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const only = args.only ? new Set(String(args.only).split(',')) : null;
const out = join(root, process.env.UX05B_OUT ?? (args.live ? 'cache/ux05b/qualify-live' : 'cache/ux05b/qualify'));
mkdirSync(out, { recursive: true });

// --live reads public Sepolia read-only (the measurement wallet refuses to sign); only the sections that need no wallet
// run: keyboard, names and rebuild.
const mode = args.live ? 'live' : 'fork';
const h = await startHarness({ mode, out, account: publicLp, warmAccounts: [publicLp], rpcUrls: [primary, secondary],
  anvilPort: args.live ? 18752 : 18750, webPort: args.live ? 18753 : 18751, forkSource: process.env.UX05_FORK_URL ?? secondary, forkBlock: process.env.UX05_FORK_BLOCK,
  build: !args['no-build'] });
const { cdp, evaluate, waitFor, click, log, results, sleep, q } = h;
const WIDTHS = [1440, 1024, 820, 390, 320];
const PAGES = ['overview', 'trade', 'liquidity', 'activity', 'wallet', 'research'];
const live = `document.querySelector('.live-status')?.dataset.status === 'live'`;
results.checks = {};
const failures = [];
const check = (name, ok, detail) => {
  results.checks[name] = { ok: !!ok, ...(detail === undefined ? {} : { detail }) };
  if (!ok) failures.push(name);
  console.log(ok ? '✓' : '✗', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300));
};

const KEYS = { Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, ' ': 32 };
async function press(key, { shift = false } = {}) {
  const base = { key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: KEYS[key], modifiers: shift ? 8 : 0 };
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  if (key === 'Enter') await cdp('Input.dispatchKeyEvent', { type: 'char', ...base, text: '\r' });
  if (key === ' ') await cdp('Input.dispatchKeyEvent', { type: 'char', ...base, text: ' ' });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await sleep(120);
}
/** What has focus: a short description, whether it is inside `within`, visible, and its focus indicator. */
const focused = (within = null) => evaluate(`(() => {
  const el = document.activeElement; if (!el || el === document.body) return { body: true };
  const r = el.getBoundingClientRect();
  const hasRing = n => {
    // SVG marks show focus as a stroke on the mark (a <g> on its first <rect>); outlines do not render on SVG children.
    if (n instanceof SVGElement) {
      const t = n.tagName === 'g' ? n.querySelector('rect') : n; const s = t && getComputedStyle(t);
      return !!s && s.stroke !== 'none' && parseFloat(s.strokeWidth) > 0 && s.strokeOpacity !== '0';
    }
    const s = getComputedStyle(n); return (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== 'none');
  };
  // Visually hidden radios and checkboxes draw their indicator on the card or toggle that wraps them.
  const ring = hasRing(el) || (['radio', 'checkbox'].includes(el.type) && !!el.closest('label') && hasRing(el.closest('label'))) ||
    // Inputs in a recessed well draw the ring on the well.
    (!!el.closest('.field') && el.closest('.field').matches(':has(:focus-visible)') && hasRing(el.closest('.field')));
  return { tag: el.tagName, id: el.id || null, cls: String(el.className).split(' ')[0] || null,
    text: (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40),
    visible: ((r.width > 0 && r.height > 0) || (['radio', 'checkbox'].includes(el.type) && !!el.closest('label')?.getClientRects().length)) && !el.closest('[hidden]'), ring, focusVisible: el.matches(':focus-visible'),
    inside: ${within ? `!!document.querySelector(${q(within)})?.contains(el)` : 'null'} };
})()`);

async function size(width, height = 900) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width <= 760 });
}
async function go(hash) {
  await evaluate(`location.hash = ${q(hash)}`);
  await sleep(600);
}
async function connect() {
  if (await evaluate(`document.querySelector('#wallet-link')?.dataset.connected !== 'true'`)) {
    await go('wallet');
    await click('[data-connector="app05-fork-wallet"]');
  }
  await waitFor(`document.querySelector('#wallet-link')?.dataset.connected === 'true'`, 'wallet connected', 60_000);
  await waitFor(`/Wallet snapshot/.test(document.querySelector('#wallet-balances')?.textContent ?? '')`, 'wallet balances', 120_000);
}
/**
 * Any page target besides the app's own (a key press that opened a link in a new tab) is recorded, then closed, and the app
 * page is brought back to the front: a hidden page pauses every read by design, which would stall the next section.
 */
results.extraTabs = [];
async function front() {
  const { targetInfos } = await cdp('Target.getTargets', {}, null);
  const own = await evaluate('location.href');
  for (const t of targetInfos.filter(t => t.type === 'page' && !t.url.startsWith(h.origin) && t.url !== 'about:blank')) {
    results.extraTabs.push(t.url);
    await cdp('Target.closeTarget', { targetId: t.targetId }, null).catch(() => {});
  }
  await cdp('Page.bringToFront');
  if (await evaluate('document.hidden')) log('page still hidden after bringToFront', { own });
}
async function section(name, fn) {
  if (only && !only.has(name)) return;
  if (mode === 'live' && !['keyboard', 'names', 'rebuild'].includes(name)) return log(`skip ${name} (needs the fork wallet)`);
  await front().catch(e => log('front failed', { error: e.message }));
  const t = Date.now();
  try {
    await fn();
    log(`section ${name}`, { ms: Date.now() - t });
  } catch (error) {
    const probe = await evaluate(`({ hash: location.hash, hidden: document.hidden, visibility: document.visibilityState, connected: document.querySelector('#wallet-link')?.dataset.connected,
      status: document.querySelector('#wallet-status')?.textContent.trim().slice(0, 200), connection: document.querySelector('#wallet-connection')?.innerText.slice(0, 200),
      balances: document.querySelector('#wallet-balances')?.innerText.slice(0, 200),
      trade: document.querySelector('#trade-form')?.innerText.replace(/\\s+/g, ' ').slice(0, 400), focus: document.activeElement?.outerHTML.slice(0, 120) })`).catch(e => e.message);
    check(`section ${name} completed`, false, { error: error.message.split('\n')[0], probe });
    await evaluate(`document.querySelectorAll('dialog[open]').forEach(d => d.close())`).catch(() => {});
  }
}
async function shot(name, viewportOnly = false) {
  await sleep(300);
  const dims = await evaluate(`({ width: document.documentElement.clientWidth, height: Math.max(document.documentElement.scrollHeight, innerHeight) })`);
  const { data } = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 72, captureBeyondViewport: !viewportOnly,
    ...(viewportOnly ? {} : { clip: { x: 0, y: 0, width: dims.width, height: Math.min(dims.height, 7000), scale: 1 } }) });
  writeFileSync(join(out, `${name}.jpg`), Buffer.from(data, 'base64'));
  results.screenshots.push(`${name}.jpg`);
}
/**
 * Horizontal overflow of the page, and elements that stick out of their own panel or dialog (clipped content that a
 * page-level check would miss because panels hide overflow).
 */
const layout = width => evaluate(`(() => {
  const page = { scroll: document.documentElement.scrollWidth, width: innerWidth };
  const boxes = [...document.querySelectorAll('.panel, .glass, dialog[open], .swap-ticket, .commitment-card')].filter(b => b.offsetParent || b.matches('dialog[open]'));
  const sticking = [];
  for (const box of boxes) {
    const br = box.getBoundingClientRect();
    for (const el of box.querySelectorAll('*')) {
      if (!el.offsetParent || el.closest('.table-scroll, .feed-filters, .seg, .type-chips, .sr')) continue;
      const r = el.getBoundingClientRect();
      if (r.width && (r.right > br.right + 1 || r.left < br.left - 1)) {
        sticking.push((el.id ? '#' + el.id : el.tagName + '.' + String(el.className).split(' ')[0]) + ' in ' + (box.id || String(box.className).split(' ')[0]) +
          ' ' + Math.round(r.right - br.right));
        break;
      }
    }
  }
  return { page, overflow: page.scroll > ${width} + 1 || page.width > ${width} + 1, sticking: sticking.slice(0, 8) };
})()`);

/** Unnamed controls, unlabelled form fields and duplicate IDs, from the browser's accessibility tree and the DOM. */
async function names(label) {
  const { nodes } = await cdp('Accessibility.getFullAXTree');
  const interactive = new Set(['button', 'link', 'textbox', 'combobox', 'checkbox', 'radio', 'spinbutton', 'slider', 'switch', 'tab', 'menuitem', 'searchbox', 'listbox']);
  const unnamed = nodes.filter(n => !n.ignored && interactive.has(n.role?.value) && !String(n.name?.value ?? '').trim())
    .map(n => `${n.role.value}#${n.backendDOMNodeId}`);
  let described = [];
  if (unnamed.length) {
    described = await evaluate(`[...document.querySelectorAll('button, a[href], input, select, textarea, [role="tab"]')].filter(e => e.offsetParent || e.closest('dialog[open]'))
      .filter(e => !(e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.labels?.length || e.textContent.trim() || e.title || e.type === 'hidden'))
      .map(e => e.outerHTML.slice(0, 120))`);
  }
  const dom = await evaluate(`(() => {
    const fields = [...document.querySelectorAll('input:not([type="hidden"]), select, textarea')].filter(e => e.offsetParent || e.closest('dialog[open]'));
    const unlabelled = fields.filter(e => !(e.labels?.length || e.getAttribute('aria-label') || e.getAttribute('aria-labelledby'))).map(e => e.outerHTML.slice(0, 120));
    const ids = {}; for (const e of document.querySelectorAll('[id]')) ids[e.id] = (ids[e.id] ?? 0) + 1;
    const duplicates = Object.entries(ids).filter(([, n]) => n > 1).map(([id]) => id);
    const broken = [...document.querySelectorAll('[aria-labelledby], [aria-describedby], label[for]')].flatMap(e =>
      [...(e.getAttribute('aria-labelledby') ?? '').split(' '), ...(e.getAttribute('aria-describedby') ?? '').split(' '), e.getAttribute('for') ?? '']
        .filter(Boolean).filter(id => !document.getElementById(id)).map(id => e.tagName + '→' + id));
    return { fields: fields.length, unlabelled, duplicates, broken };
  })()`);
  check(`names ${label}`, !unnamed.length && !dom.unlabelled.length && !dom.duplicates.length && !dom.broken.length,
    { controls: nodes.filter(n => !n.ignored && interactive.has(n.role?.value)).length, fields: dom.fields, unnamed: described.length ? described : unnamed,
      unlabelled: dom.unlabelled, duplicates: dom.duplicates, broken: dom.broken });
}

/** Opens a dialog with the keyboard from `opener`, then checks focus, Tab containment, Escape and focus return. */
async function dialogByKeyboard(label, selector, dialog, { closeWith = 'Escape', tabs = 25 } = {}) {
  // The first visible match (some openers also exist in hidden empty-state markup), marked so focus return can be checked.
  await waitFor(`[...document.querySelectorAll(${q(selector)})].some(e => e.offsetParent && !e.disabled)`, `${label} opener`, 120_000);
  await evaluate(`(() => { document.querySelectorAll('[data-qa-opener]').forEach(e => e.removeAttribute('data-qa-opener'));
    const el = [...document.querySelectorAll(${q(selector)})].find(e => e.offsetParent && !e.disabled); el.dataset.qaOpener = '';
    el.scrollIntoView({ block: 'center' }); el.focus(); })()`);
  const opener = '[data-qa-opener]';
  await press('Enter');
  await waitFor(`document.querySelector(${q(dialog)})?.open`, `${label} open`, 60_000);
  await sleep(300);
  const first = await focused(dialog);
  const stops = [];
  for (let i = 0; i < tabs; i++) {
    await press('Tab');
    stops.push(await focused(dialog));
  }
  for (let i = 0; i < 4; i++) {
    await press('Tab', { shift: true });
    stops.push(await focused(dialog));
  }
  const escaped = stops.filter(s => !s.body && !s.inside);
  const noRing = stops.filter(s => !s.body && s.inside && !s.ring);
  await names(`${label} dialog`);
  if (closeWith === 'button') {
    await evaluate(`document.querySelector(${q(dialog)}).querySelector('[data-dialog-close]').focus()`);
    await press('Enter');
  } else {
    await press('Escape');
  }
  await sleep(300);
  const closed = await evaluate(`!document.querySelector(${q(dialog)}).open`);
  const back = await evaluate(`document.activeElement === document.querySelector(${q(opener)})`);
  check(`dialog ${label}: focus moves in on open`, first.inside === true, first);
  check(`dialog ${label}: Tab and Shift+Tab stay inside (${stops.length} presses)`, !escaped.length, escaped.slice(0, 3));
  check(`dialog ${label}: every focus stop shows a focus indicator`, !noRing.length, noRing.slice(0, 3));
  check(`dialog ${label}: ${closeWith === 'button' ? 'close button (Enter)' : 'Escape'} closes it`, closed);
  check(`dialog ${label}: focus returns to the opener`, back, await focused());
}

try {
  await cdp('Accessibility.enable');
  await size(1440);
  await cdp('Page.navigate', { url: `${h.origin}/live/#overview` });
  await waitFor(live, 'live snapshot', 240_000);
  await waitFor(`document.querySelector('#hook-activity')?.dataset.period !== 'none'`, 'history', 240_000).catch(() => {});

  await section('keyboard', async () => {
    // A fresh load without a fragment (a fragment moves the browser's sequential focus starting point to its target): the
    // first Tab reaches the skip link, Enter on it moves focus to the main region.
    await cdp('Page.navigate', { url: `${h.origin}/live/` });
    await waitFor(live, 'live snapshot', 240_000);
    await press('Tab');
    const skip = await focused();
    check('keyboard: first Tab reaches the skip link', skip.cls === 'skip' && skip.visible && skip.ring, skip);
    await press('Enter');
    const main = await evaluate(`document.activeElement?.id`);
    check('keyboard: skip link moves focus to the main region', main === 'main', main);
    // Tab through the start of the page from the top: every stop visible with an indicator, nothing hidden.
    await evaluate(`document.activeElement.blur(); window.scrollTo(0, 0)`);
    const stops = [];
    for (let i = 0; i < 40; i++) {
      await press('Tab');
      stops.push(await focused());
    }
    const hidden = stops.filter(s => !s.body && !s.visible);
    const noRing = stops.filter(s => !s.body && !s.ring);
    check('keyboard: 40 Tab stops on Overview are all visible', !hidden.length, hidden.slice(0, 3));
    check('keyboard: every Tab stop shows a focus indicator', !noRing.length, noRing.slice(0, 3));
    results.overviewTabOrder = stops.map(s => s.body ? 'body' : `${s.tag}${s.id ? '#' + s.id : ''} ${s.text}`);
    // Navigation by Enter.
    await evaluate(`document.querySelector('#site-nav a[href$="#liquidity"]').focus()`);
    await press('Enter');
    check('keyboard: Enter on a navigation link opens the page', await evaluate(`location.hash === '#liquidity' && !document.querySelector('[data-page="liquidity"]').hidden`));
    // Activity tabs: arrow keys move the selection and focus.
    await go('activity');
    await evaluate(`document.querySelector('[data-activity-tab="wallet"]').focus()`);
    await press('ArrowRight');
    const tab1 = await evaluate(`({ sel: document.querySelector('[aria-selected="true"][data-activity-tab]')?.dataset.activityTab, focus: document.activeElement?.dataset.activityTab,
      evidence: !document.getElementById('recorded-evidence').hidden })`);
    await press('ArrowLeft');
    const tab2 = await evaluate(`({ sel: document.querySelector('[aria-selected="true"][data-activity-tab]')?.dataset.activityTab, focus: document.activeElement?.dataset.activityTab })`);
    check('keyboard: Activity tabs follow the arrow keys', tab1.sel === 'evidence' && tab1.focus === 'evidence' && tab1.evidence && tab2.sel === 'wallet' && tab2.focus === 'wallet', { tab1, tab2 });
    // Trade: strategy radio cards by arrow keys (native radio group), slippage disclosure by Enter.
    await go('trade');
    await waitFor(`!!document.querySelector('#trade-form input[type="radio"]')`, 'trade form', 60_000);
    const radios = await evaluate(`[...document.querySelectorAll('#trade-form input[type="radio"]')].map(r => r.name + ':' + r.value)`);
    await evaluate(`(document.querySelector('#trade-form input[type="radio"]:checked') ?? document.querySelector('#trade-form input[type="radio"]')).focus()`);
    const before = await evaluate(`document.querySelector('#trade-form input[type="radio"]:checked')?.value`);
    await press('ArrowDown');
    const after = await evaluate(`document.querySelector('#trade-form input[type="radio"]:checked')?.value`);
    const ring = await focused();
    check('keyboard: strategy cards change by arrow keys with a visible indicator', radios.length > 1 && before !== after && ring.ring, { radios, before, after, ring });
    await press('ArrowUp');
    const pop = await evaluate(`!!document.querySelector('#trade-form details summary')`);
    if (pop) {
      await evaluate(`document.querySelector('#trade-form details summary').focus()`);
      await press('Enter');
      const open = await evaluate(`document.querySelector('#trade-form details').open`);
      await press('Enter');
      check('keyboard: slippage settings open and close by Enter', open && await evaluate(`!document.querySelector('#trade-form details').open`));
    }
  });

  await section('dialogs', async () => {
    await connect();
    await go('liquidity');
    await dialogByKeyboard('deposit', '[data-lp-open="deposit"]', '#deposit-panel');
    await dialogByKeyboard('withdraw', '[data-lp-open="withdraw"]', '#withdraw-panel', { closeWith: 'button' });
    // Swap review: a real quote on the fork, then Review swap by keyboard.
    await go('trade');
    await waitFor(`!!document.querySelector('#trade-amount')`, 'trade amount', 60_000);
    await click('#trade-form [value="sellA"]');
    await h.type('#trade-form [name="amount"]', '0.1');
    await evaluate(`document.querySelector('#trade-form button[type="submit"]').focus()`);
    await press('Enter');
    await waitFor(`!document.querySelector('#trade-continue').hidden || document.querySelector('#swap-dialog')?.open`, 'quote', 180_000);
    // A quote may bring its dialog forward by itself (the guided request reaching "ready"); start from a closed dialog.
    if (await evaluate(`document.querySelector('#swap-dialog').open`)) {
      await press('Escape');
      await sleep(300);
    }
    await dialogByKeyboard('swap review', '#trade-continue', '#swap-dialog');
    // Settlement lookup and the body-level wallet dialog are opened by request results; their markup is checked by names.
  });

  await section('names', async () => {
    await size(1440);
    for (const page of PAGES) {
      await go(page);
      await sleep(800);
      await names(`page ${page}`);
    }
  });

  await section('rebuild', async () => {
    // Clear cached history and rebuild, three times: when the saved overview snapshot is back in IndexedDB, and when the
    // rebuilt history is ready and complete. Before UX-05B the snapshot came back only at the next 60 s poll.
    await size(1440);
    await cdp('Page.navigate', { url: `${h.origin}/live/#overview` });
    await waitFor(live, 'live snapshot', 240_000);
    await waitFor(`document.querySelector('#hook-activity')?.dataset.period !== 'none'`, 'history', 240_000).catch(() => {});
    const keys = `new Promise(ok => { const r = indexedDB.open('porkfolio-index'); r.onsuccess = () => {
      const q = r.result.transaction('snapshots').objectStore('snapshots').getAllKeys(); q.onsuccess = () => { ok(q.result.map(String)); r.result.close(); }; }; })`;
    const stored = `${keys}.then(k => k.some(key => key.endsWith(':overview')))`;
    results.rebuild = [];
    for (let i = 0; i < 3; i++) {
      await waitFor(stored, 'snapshot stored before reset', 120_000);
      await evaluate(`document.querySelector('details:has(#history-reset)')?.setAttribute('open', '')`);
      await click('#history-reset');
      await click('#history-reset');
      const t = Date.now();
      // The reset empties the store first; wait for the "Indexing" state so the timings start after the clear.
      const run = { snapshotMs: null, readyMs: null, complete: null };
      const deadline = t + 240_000;
      while (Date.now() < deadline && (run.snapshotMs === null || run.readyMs === null)) {
        if (run.snapshotMs === null && await evaluate(stored).catch(() => false)) run.snapshotMs = Date.now() - t;
        if (run.readyMs === null && Date.now() - t > 300 && await evaluate(`!!document.querySelector('#hook-activity') && document.querySelector('#hook-activity').dataset.period !== 'none' && !/syncing…/.test(document.querySelector('#history-cache')?.textContent ?? '')`).catch(() => false)) run.readyMs = Date.now() - t;
        await sleep(100);
      }
      run.complete = await evaluate(`!document.querySelector('[data-history="incomplete"]')`);
      results.rebuild.push(run);
      log('rebuild', run);
    }
    const worst = Math.max(...results.rebuild.map(r => r.snapshotMs ?? Infinity));
    check('rebuild: the saved snapshot is back within 2 s of a reset (3 runs)', worst <= 2_000, results.rebuild);
    check('rebuild: history is ready and complete again after each reset', results.rebuild.every(r => r.readyMs !== null && r.complete), results.rebuild);
  });

  await section('widths', async () => {
    await connect();
    for (const width of WIDTHS) {
      await size(width, width <= 390 ? 844 : 900);
      for (const page of PAGES) {
        await go(page);
        if (page === 'liquidity') await waitFor(`!!document.querySelector('#lp-position [data-tile="position"], #lp-position [data-lp-state]')`, 'lp position', 240_000).catch(() => {});
        await sleep(700);
        const l = await layout(width);
        check(`width ${width} ${page}: no horizontal overflow, nothing outside its panel`, !l.overflow && !l.sticking.length, l.overflow || l.sticking.length ? l : undefined);
        await shot(`w${width}-${page}`);
      }
    }
    // Sheets at the narrowest width.
    await size(320, 640);
    await go('liquidity');
    for (const [name, opener, dialog] of [['deposit', '[data-lp-open="deposit"]', '#deposit-panel'], ['withdraw', '[data-lp-open="withdraw"]', '#withdraw-panel']]) {
      await waitFor(`[...document.querySelectorAll(${q(opener)})].some(e => e.offsetParent && !e.disabled)`, `${name} opener`, 120_000);
      await evaluate(`[...document.querySelectorAll(${q(opener)})].find(e => e.offsetParent && !e.disabled).click()`);
      await waitFor(`document.querySelector(${q(dialog)})?.open`, `${name} sheet`, 30_000);
      await sleep(400);
      const d = await evaluate(`(() => { const d = document.querySelector(${q(dialog)}); const r = d.getBoundingClientRect();
        return { width: Math.round(r.width), scroll: d.scrollWidth, client: d.clientWidth, right: Math.round(r.right) }; })()`);
      const l = await layout(320);
      check(`width 320 ${name} sheet fits`, d.scroll <= d.client + 1 && d.right <= 321 && !l.sticking.length, { ...d, sticking: l.sticking });
      await shot(`w320-${name}-sheet`, true);
      await evaluate(`document.querySelector(${q(dialog)}).close()`);
    }
    await size(1440);
  });
  results.failures = failures;
  results.passed = !failures.length;
} catch (error) {
  results.passed = false;
  results.error = error.message;
  console.error(error);
} finally {
  await h.close();
}
console.log(results.passed ? `UX-05B qualification passed: ${Object.keys(results.checks).length} checks.` : `UX-05B qualification failed: ${failures.join('; ')}`);
process.exit(results.passed ? 0 : 1);
