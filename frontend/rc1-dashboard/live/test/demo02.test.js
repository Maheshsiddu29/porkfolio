import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { TOKEN_REQUEST_AMOUNTS, TOKEN_REQUEST_REPOSITORY, TOKEN_REQUEST_TERMS, tokenRequestIssue, tokenRequestUrl } from '../token-request.js';
import { renderTokenRequest, tokenRequestShort } from '../demo-tokens.js';
import { GAS, JUDGE_ALLOCATION, renderStart } from '../guide.js';
import { units } from '../../lib/num.js';
import { deployment } from '../deployments.js';
import { esc } from '../../lib/render.js';

const account = '0x00000000000000000000000000000000000a11ce';
const params = url => new URL(url).searchParams;

test('the request link opens a new issue on the public repository with the address and the allocation filled in', () => {
  const url = tokenRequestUrl(account);
  assert.ok(url.startsWith(`${TOKEN_REQUEST_REPOSITORY}/issues/new?title=`));
  assert.doesNotMatch(url, /\+/, 'spaces are percent-encoded so GitHub shows the text unchanged');
  const { title, body } = Object.fromEntries(params(url));
  assert.equal(title, 'Demo tokens: 3,000 pUSD and 1 pETH for 0x0000…11ce');
  assert.match(body, /\*\*Network:\*\* Ethereum Sepolia \(chain ID 11155111\)/);
  assert.ok(body.includes(`**Address:** ${account}`));
  assert.match(body, /I understand this issue is public/);
  assert.match(body, /distribution is manual/);
  assert.match(body, /Sepolia ETH for gas separately/);
  assert.match(body, /Do not post a secret key/);
});

test('the requested amounts are the judge allocation the owner sends', () => {
  const { funded, counter } = deployment.tokens;
  assert.equal(TOKEN_REQUEST_AMOUNTS.pUSD, units(JUDGE_ALLOCATION.funded, funded.decimals));
  assert.equal(TOKEN_REQUEST_AMOUNTS.pETH, units(JUDGE_ALLOCATION.counter, counter.decimals));
  // fund_judge.py holds the same allocation in raw units.
  const script = readFileSync(new URL('../../../../script/demo01/fund_judge.py', import.meta.url), 'utf8');
  assert.match(script, /ALLOCATION = \{"pUSD": 3_000 \* 10\*\*6, "pETH": 1 \* 10\*\*18\}/);
});

test('without a valid address the issue asks for one instead of inventing it', () => {
  for (const value of [undefined, null, '', '0x123', `${account}00`, 'javascript:alert(1)']) {
    const { title, body } = tokenRequestIssue(value);
    assert.match(title, /for my Sepolia address$/);
    assert.match(body, /\*\*Address:\*\* <paste your Sepolia wallet address>/);
  }
});

test('wallet panel: connected on Sepolia shows the address, a copy button, the prefilled link and every condition', () => {
  const html = renderTokenRequest({ account, chainId: 11155111n });
  assert.match(html, new RegExp(`id="token-request-address" class="mono" value="${account}" readonly`));
  assert.match(html, new RegExp(`data-copy-address="${account}"`));
  assert.ok(html.includes(`href="${esc(tokenRequestUrl(account))}"`));
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /opens a public GitHub issue in a new tab/);
  for (const term of TOKEN_REQUEST_TERMS) assert.ok(html.includes(esc(term)), term);
  assert.doesNotMatch(html, /Your wallet is on chain/);
});

test('wallet panel: no wallet gives a placeholder link and no copy button; another network is told where tokens arrive', () => {
  const none = renderTokenRequest({});
  assert.doesNotMatch(none, /data-copy-address/);
  assert.match(none, /Connect a wallet to fill in your address/);
  assert.ok(none.includes(`href="${esc(tokenRequestUrl())}"`));
  const mainnet = renderTokenRequest({ account, chainId: 1n });
  assert.match(mainnet, /Your wallet is on chain 1\. Tokens are sent\s+on Ethereum Sepolia \(11155111\)/);
});

test('Start here step 5 offers the request until the tokens arrive, with the address only on Sepolia', () => {
  const wallet = (eth, funded, counter) => ({ eth, code: '0x', timestamp: 0n, funded: { balance: funded }, counter: { balance: counter } });
  const empty = renderStart({ wallets: 1, session: { account, chainId: 11155111n }, snapshot: wallet(GAS.recommended, 0n, 0n) });
  assert.ok(empty.includes(tokenRequestShort(account)));
  assert.match(empty, /Request them with a public GitHub issue/);
  const other = renderStart({ wallets: 1, session: { account, chainId: 1n } });
  assert.ok(other.includes(tokenRequestShort(null)), 'off Sepolia the link carries no address');
  const funded = renderStart({ wallets: 1, session: { account, chainId: 11155111n },
    snapshot: wallet(GAS.recommended, JUDGE_ALLOCATION.funded, JUDGE_ALLOCATION.counter) });
  assert.doesNotMatch(funded, /data-token-request/);
});
