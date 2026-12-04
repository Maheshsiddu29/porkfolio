import { esc } from '../lib/render.js';

// Plain-language explanations for the SDK, wallet and transaction-manager messages a trader is most likely to meet.
// The original message stays available under "Details", so nothing technical is lost.
const RULES = [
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
  [/rpc|network error|fetch failed|timed? ?out|rate limit|request exceeds|unavailable|could not be reached/i,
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
