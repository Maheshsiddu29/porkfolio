import { esc } from '../lib/render.js';

// Plain-language explanations for the SDK, wallet and transaction-manager messages a trader is most likely to meet.
// The original message stays available under "Details", so nothing technical is lost.
const RULES = [
  // Liquidity: matched first so deposit and withdrawal errors are not described as trade errors.
  [/deposits must be worth at least|belowminimum/i,
    'This deposit is below the 1,000 pUSD minimum. pETH counts at the fixed admission reference of 3,000 pUSD. Increase the amount.'],
  [/balance for this deposit|insufficient token balance to mint/i,
    'Your wallet does not hold enough of this token for the deposit. Lower the amount or get test tokens from the setup guide.'],
  [/approve the claim gateway to burn/i, 'Allow the converter to burn these claims first, then convert them.'],
  [/approve the claim gateway for this amount|approve the shard for these claims|mint enough claims/i,
    'An earlier deposit step is not in place yet. Continue the deposit steps in order.'],
  [/insufficient claims/i, 'You do not hold enough claims for this conversion.'],
  [/nothing is withdrawable until the unexpired lots mature/i,
    'Nothing can be withdrawn until your deposits are 24 hours old in block time.'],
  [/funds open commitments/i, 'Your free capital is funding open trades. It returns when those trades settle.'],
  [/withdrawal simulation failed/i, 'The reserve could not simulate a withdrawal for this account, so none is offered. It is checked again at the next refresh.'],
  [/shardfull/i, 'The reserve already has its maximum of 32 LPs, so it cannot admit a new account now.'],
  [/pendingcap/i, 'Too many deposits are still activating. Wait about 12 seconds and try again.'],
  [/lotcap/i, 'You already have 32 deposits younger than 24 hours. Wait for the oldest to mature.'],
  [/no lp position/i, 'This account has no LP position in the shared reserve.'],
  [/oracle reference is (stale|unavailable)|stale or uncertain|pricing unavailable/i,
    'Prices are paused because the price feed is out of date. Trading resumes when it updates. Nothing was sent.'],
  [/exceeds (currently )?fundable liquidity|hook amount limit/i, 'There is not enough available liquidity for this size. Try a smaller amount.'],
  [/size-dependent edge limit/i, 'This order is larger than Hook B accepts. Try a smaller amount.'],
  [/outside the reviewed bounds|quote block changed/i, 'The price moved beyond your slippage setting. Get a new quote.'],
  [/deadline has expired|quote expired|review expired/i, 'This quote expired. Get a new quote.'],
  [/insufficient native eth/i, 'Your wallet does not have enough Sepolia ETH to pay the network fee.'],
  [/insufficient (p(usd|eth)|\w+) balance/i, 'Your wallet does not hold enough of the token this trade spends.'],
  [/approve .* for permit2|permit2 allowance|set the .* permit2/i, 'An approval is missing or has expired. Complete the approval steps first.'],
  [/rejected the transaction|user rejected|user denied/i, 'You declined the request in your wallet. Nothing was sent.'],
  [/account or network changed/i, 'Your wallet account or network changed. Start this step again.'],
  [/only a filled, unsettled commitment/i, 'This commitment is already settled, so there is nothing to recycle.'],
  [/rpc|network error|fetch failed|http request failed|timed? ?out|rate limit|request exceeds|unavailable|could not be reached/i,
    'Sepolia could not be reached just now. Try again in a moment.'],
];

export function plainMessage(message) {
  if (!message) return '';
  return RULES.find(([pattern]) => pattern.test(message))?.[1] ?? message;
}

/** A message for the primary flow, with the original wording in a collapsed details element when it differs. */
export function renderMessage(message) {
  if (!message) return '';
  const plain = plainMessage(message);
  return `<span class="plain-message">${esc(plain)}</span>${plain === message ? '' :
    ` <details class="inline-details"><summary>Details</summary><code>${esc(message)}</code></details>`}`;
}
