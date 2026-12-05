import test from 'node:test';
import assert from 'node:assert/strict';
import { readRecording } from '../build/recording.js';
import { dashboardLink, liveLink, resolveDashboardUrl } from '../build/links.js';
import { renderPage } from '../src/components.js';

test('the local demo contains the recorded deposits and funded hooks', () => {
  const demo = readRecording();
  assert.equal(demo.deposited, '100,000');
  assert.equal(demo.providers, 3);
  assert.equal(demo.hooks, 2);
});

test('the lending snapshot uses disjoint USDC amounts from the selected block', () => {
  const stage = readRecording().phases.find(p => p.key === 'lend');
  assert.equal(stage.block, '42');
  assert.equal(stage.total, '100,000');
  assert.deepEqual(stage.parts.map(p => [p.amount, p.share]), [
    ['39,500', '39.50%'], ['21,000', '21.00%'], ['39,500', '39.50%'],
  ]);
});

test('links preserve the configured dashboard location and select the local recording stage', () => {
  const dashboard = 'https://demo.example/app/?mode=read#/old';
  assert.equal(dashboardLink(dashboard, 0), 'https://demo.example/app/?mode=read#/monitor?stage=0');
  const demo = readRecording();
  const html = renderPage(demo, dashboard);
  for (const phase of demo.phases) assert.ok(html.includes(dashboardLink(dashboard, phase.index)));
  assert.ok(html.includes('Private local chain · Test assets'));
  assert.ok(!html.includes('—'));
});

test('a hosted build requires a public dashboard origin and local builds keep the loopback default', () => {
  assert.equal(resolveDashboardUrl(undefined, false), 'http://127.0.0.1:8764/');
  assert.equal(resolveDashboardUrl('', false), 'http://127.0.0.1:8764/');
  assert.throws(() => resolveDashboardUrl('', true), /DASHBOARD_URL is required/);
  assert.equal(resolveDashboardUrl('https://dash.example/'), 'https://dash.example/');
});

test('invalid dashboard configurations fail at build time', () => {
  for (const url of ['javascript:alert(1)', 'https://user:pass@example.com/', 'bad-url']) {
    assert.throws(() => dashboardLink(url));
  }
});

test('the judge quickstart links into the live dashboard and labels the test tokens', () => {
  const dashboard = 'https://dash.example/app/?mode=read#/old';
  assert.equal(liveLink(dashboard, 'lp'), 'https://dash.example/app/live/#lp');
  assert.equal(liveLink('http://127.0.0.1:8764/'), 'http://127.0.0.1:8764/live/#start');
  assert.throws(() => liveLink('javascript:alert(1)'));
  const html = renderPage(readRecording(), dashboard);
  for (const section of ['start', 'lp', 'trade', 'receipts']) assert.ok(html.includes(liveLink(dashboard, section)), section);
  const steps = [...html.matchAll(/<span class="step-no" aria-hidden="true">(\d)<\/span>/g)].map(m => Number(m[1]));
  assert.deepEqual(steps, [1, 2, 3, 4, 5, 6]);
  assert.match(html, /pUSD and pETH are Porkfolio test tokens\.<\/strong> They have a fixed supply and no value/);
  assert.match(html, /cannot be\s+redeemed for USDC, ETH or anything else/);
  assert.match(html, /There is no faucet/);
  assert.match(html, /disabled on Sepolia/);
  assert.doesNotMatch(html, /The site and dashboard are read-only/);
});

test('the quickstart offers a public GitHub issue for demo tokens, with its conditions, on the project repository', async () => {
  const { TOKEN_REQUEST_REPOSITORY, TOKEN_REQUEST_TERMS, tokenRequestUrl } = await import('../../rc1-dashboard/live/token-request.js');
  const { REPOSITORY } = await import('../build/docs-data.js');
  assert.equal(TOKEN_REQUEST_REPOSITORY, REPOSITORY, 'requests go to the repository the docs link to');
  const html = renderPage(readRecording(), 'https://dash.example/');
  const card = html.slice(html.indexOf('id="request-tokens"'), html.indexOf('</article>', html.indexOf('id="request-tokens"')));
  assert.ok(card.includes(`href="${tokenRequestUrl().replaceAll('&', '&amp;')}" target="_blank" rel="noopener noreferrer">Request demo tokens`));
  assert.match(card, /opens a public GitHub issue in a new tab/);
  for (const term of TOKEN_REQUEST_TERMS) assert.ok(card.includes(term), term);
  assert.ok(card.includes(liveLink('https://dash.example/', 'wallet')));
  assert.match(html, /Request Porkfolio test tokens/);
});
