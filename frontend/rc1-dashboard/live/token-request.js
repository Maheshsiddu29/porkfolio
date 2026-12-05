// Demo-token requests: a prefilled public GitHub issue on the project repository. Nothing here sends tokens, stores an
// address or talks to a server: the link opens GitHub, where the requester reviews the text and submits it themselves.
// The owner distributes the tokens by hand after review (docs/demo01/TOKEN_ALLOCATION.md). Shared by the live app and the
// website build, so it has no imports.

/** Public repository whose issue tracker receives requests (GitHub Issues enabled; checked 2026-12-05). */
export const TOKEN_REQUEST_REPOSITORY = 'https://github.com/Maheshsiddu29/porkfolio';
/** The per-judge allocation, as written in requests. Same values as `JUDGE_ALLOCATION` in guide.js and fund_judge.py. */
export const TOKEN_REQUEST_AMOUNTS = { pUSD: '3,000', pETH: '1' };
export const SEPOLIA_CHAIN_ID = 11155111;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** The plain-language terms shown next to every request button. */
export const TOKEN_REQUEST_TERMS = [
  'The request is a public GitHub issue: your address and GitHub username are visible to everyone. You need a GitHub account.',
  'Tokens are sent by hand after the Porkfolio team reviews the request. It is not instant and nothing is sent automatically.',
  'Sepolia ETH for gas is not included. Get it separately from a public Sepolia faucet.',
  'Never post a secret key, recovery phrase or password. Porkfolio will never ask for one.',
];

/** Issue title and body for `address`, or with a placeholder when no valid address is given. */
export function tokenRequestIssue(address) {
  const valid = typeof address === 'string' && ADDRESS.test(address);
  const shown = valid ? address : '<paste your Sepolia wallet address>';
  const { pUSD, pETH } = TOKEN_REQUEST_AMOUNTS;
  return {
    title: `Demo tokens: ${pUSD} pUSD and ${pETH} pETH for ${valid ? `${address.slice(0, 6)}…${address.slice(-4)}` : 'my Sepolia address'}`,
    body: [
      '## Demo token request',
      '',
      `- **Network:** Ethereum Sepolia (chain ID ${SEPOLIA_CHAIN_ID})`,
      `- **Address:** ${shown}`,
      `- **Requested:** ${pUSD} pUSD and ${pETH} pETH (Porkfolio test tokens with no value)`,
      '',
      '- [ ] I understand this issue is public: my address and GitHub username are visible to everyone.',
      '- [ ] I understand distribution is manual and needs the Porkfolio team\'s approval.',
      '- [ ] I will get Sepolia ETH for gas separately; this request does not include ETH.',
      '- [ ] This is a directly controlled account (not a smart or delegated account) on Ethereum Sepolia.',
      '',
      'Do not post a secret key, recovery phrase or password here. Porkfolio will never ask for one.',
    ].join('\n'),
  };
}

/** The GitHub "new issue" URL with the title and body filled in. */
export function tokenRequestUrl(address) {
  const { title, body } = tokenRequestIssue(address);
  // Percent-encoded (spaces as %20, not +), so the text arrives unchanged in GitHub's form.
  return `${TOKEN_REQUEST_REPOSITORY}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}
