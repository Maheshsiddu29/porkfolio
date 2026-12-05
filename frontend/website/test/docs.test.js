import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { readDocsData, REVISION, EXAMPLES } from '../build/docs-data.js';
import { renderDocs } from '../src/docs/index.js';
import { API } from '../src/docs/pages-dev.js';
import { esc, ORDER } from '../src/docs/layout.js';
import { liveLink } from '../build/links.js';

const dashboard = 'https://dash.example/';
const data = readDocsData();
const pages = renderDocs(dashboard, data);
const bySlug = Object.fromEntries(pages.map(p => [p.slug, p]));
const paths = Object.fromEntries(ORDER.map(([slug, path]) => [path, slug]));
const ids = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
const repo = new URL('../../../', import.meta.url);

test('every documentation page renders once with unique section anchors', () => {
  assert.deepEqual(pages.map(p => p.slug), ['overview', 'app', 'protocol', 'sdk', 'hooks', 'evidence', 'reference']);
  for (const page of pages) {
    const all = [...page.html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
    assert.equal(new Set(all).size, all.length, `duplicate id on ${page.slug}`);
    assert.match(page.html, /Sepolia testnet/);
    assert.ok(page.html.includes(liveLink(dashboard, 'overview')), `${page.slug} links to the live app`);
  }
});

// The tutorials must show exactly the programs that `npm run examples:fork` executed, and their recorded output.
test('SDK tutorials embed the executable examples and their recorded output verbatim', () => {
  const html = bySlug.sdk.html;
  for (const name of EXAMPLES) {
    assert.ok(html.includes(esc(data.examples[name].trimEnd())), `${name} source differs`);
    assert.ok(html.includes(esc(data.outputs[name])), `${name} output differs`);
    assert.match(data.examples[name], /from '@porkfolio\/sdk'/, `${name} imports the package like an application`);
  }
  assert.ok(html.includes(`block ${data.outputs.block.toLocaleString('en-US')}`));
});

// Each documented function name must be a real export of the SDK entry point, so no tutorial invents an identifier.
test('every SDK function in the API reference is exported by sdk/src/index.ts', () => {
  const modules = [...data.exportsIndex.matchAll(/export \* from '\.\/(.+?)'/g)].map(m => m[1]);
  const exported = new Set();
  for (const module of modules) {
    const text = readFileSync(new URL(`sdk/src/${module}`, repo), 'utf8');
    for (const m of text.matchAll(/export (?:async )?(?:function|const) (\w+)/g)) exported.add(m[1]);
  }
  const names = API.flatMap(([, rows]) => rows.flatMap(([sig]) => sig.split(' / ').map(s => s.match(/^\w+/)[0])));
  assert.ok(names.length >= 20);
  for (const name of names) assert.ok(exported.has(name), `${name} is not an SDK export`);
  for (const name of ['DEFAULT_TRADE_BPS', 'MAX_TRADE_BPS', 'LOT_TENURE', 'EXIT_MATURITY']) assert.ok(exported.has(name), name);
});

test('addresses come from the pinned manifests and the legacy release is kept separate', () => {
  const html = bySlug.reference.html;
  const { replacement, legacy } = data.router02;
  const legacyAt = html.indexOf('id="legacy"');
  for (const address of [replacement.router.address, replacement.hookA.address, replacement.hookB.address,
    data.live02.contracts.shard.address, data.live02.tokens.funded.address, data.live02.tokens.counter.address]) {
    const at = html.indexOf(address);
    assert.ok(at > 0 && at < legacyAt, `${address} listed before the legacy section`);
  }
  for (const address of [legacy.router.address, legacy.hookA.address, legacy.hookB.address]) {
    assert.ok(html.indexOf(address) > legacyAt, `${address} only in the legacy section`);
  }
  assert.ok(html.includes(replacement.pools.poolIdA) && html.includes(replacement.pools.poolIdB));
});

test('internal links, anchors and figures resolve', () => {
  for (const page of pages) {
    for (const [, href] of page.html.matchAll(/href="([^"]+)"/g)) {
      if (href.startsWith('#')) {
        assert.ok(ids(page.html).has(href.slice(1)), `${page.slug}: missing anchor ${href}`);
      } else if (href.startsWith('/docs/figures/')) {
        assert.ok(existsSync(new URL(`../public${href}`, import.meta.url)), `${page.slug}: missing file ${href}`);
      } else if (href.startsWith('/docs/')) {
        const [path, anchor] = href.split('#');
        assert.ok(paths[path], `${page.slug}: unknown page ${href}`);
        if (anchor) assert.ok(ids(bySlug[paths[path]].html).has(anchor), `${page.slug}: missing anchor ${href}`);
      }
    }
    for (const [, src] of page.html.matchAll(/<img src="([^"]+)"/g)) {
      assert.ok(src.startsWith('/') && existsSync(new URL(`../public${src}`, import.meta.url)), `${page.slug}: missing image ${src}`);
    }
  }
});

test('every figure has alt text and an evidence class', () => {
  for (const page of pages) {
    for (const [fig] of page.html.matchAll(/<figure class="doc-figure">[\s\S]*?<\/figure>/g)) {
      assert.match(fig, /alt="[^"]{40,}"/, `${page.slug}: figure needs descriptive alt text`);
      assert.match(fig, /class="evidence" data-evidence="\w+"/, `${page.slug}: figure needs an evidence class`);
    }
  }
});

test('source links are pinned to the submitted revision and exist there', (t) => {
  const links = new Set(pages.flatMap(p => [...p.html.matchAll(/https:\/\/github\.com\/Maheshsiddu29\/porkfolio\/blob\/([0-9a-f]+)\/([^"#]+)/g)]
    .map(m => { assert.equal(m[1], REVISION); return m[2]; })));
  assert.ok(links.size > 20);
  try { execFileSync('git', ['cat-file', '-e', `${REVISION}^{commit}`], { cwd: repo, stdio: 'ignore' }); } catch {
    t.skip('the pinned revision is not available in this checkout');
    return;
  }
  for (const path of links) {
    assert.doesNotThrow(() => execFileSync('git', ['cat-file', '-e', `${REVISION}:${path}`], { cwd: repo, stdio: 'ignore' }), path);
  }
});

test('pages contain no machine paths, secrets or live-value claims', () => {
  for (const page of pages) {
    assert.doesNotMatch(page.html, /\/Users\/|PRIVATE KEY|mnemonic|apiKey|infura\.io\/v3\/\w|alchemy\.com\/v2\/\w/i, page.slug);
    assert.doesNotMatch(page.html, /guaranteed (profit|return|yield)|risk-free|\b(is|was|has been) audited\b/i, page.slug);
  }
  assert.match(bySlug.evidence.html, /not live/);
  assert.match(bySlug.overview.html, /disabled on Sepolia/);
});

test('Using the app explains how to request test tokens; the SDK guide points to it', async () => {
  const { tokenRequestUrl, TOKEN_REQUEST_TERMS } = await import('../../rc1-dashboard/live/token-request.js');
  const app = bySlug.app.html;
  assert.ok(ids(app).has('test-tokens'));
  assert.ok(app.includes(`href="${esc(tokenRequestUrl())}" target="_blank" rel="noopener noreferrer">Request demo tokens`));
  for (const term of TOKEN_REQUEST_TERMS) assert.ok(app.includes(esc(term)), term);
  assert.match(bySlug.sdk.html, /href="\/docs\/app\/#test-tokens"/);
});
