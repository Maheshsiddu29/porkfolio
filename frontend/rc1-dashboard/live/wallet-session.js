import { getAddress, isAddress, isAddressEqual, numberToHex } from 'viem';

export function walletRejected(error) {
  return error?.code === 4001 || error?.cause?.code === 4001;
}

export async function walletIdentity(provider) {
  const [accounts, chain] = await Promise.all([
    provider.request({ method: 'eth_accounts' }), provider.request({ method: 'eth_chainId' }),
  ]);
  if (typeof chain !== 'string' || !/^0x[0-9a-f]+$/i.test(chain)) throw Error('Wallet did not identify its network');
  return { account: isAddress(accounts?.[0] ?? '', { strict: false }) ? getAddress(accounts[0]) : null,
    chainId: BigInt(chain) };
}

export function sameWallet(a, b) {
  return a?.chainId === b?.chainId && !!a?.account && !!b?.account && isAddressEqual(a.account, b.account);
}

export function makeWalletSession({ chainId, remember, onChange }) {
  let current;
  let identity;
  let epoch = 0;
  let connecting = false;

  function unbind() {
    epoch++;
    for (const [event, handler] of listeners) current?.provider.removeListener?.(event, handler);
    current = identity = undefined;
  }

  function disconnect() {
    unbind();
    remember(null);
    onChange({});
  }

  async function sync() {
    const version = ++epoch;
    const selected = current;
    if (!selected) return;
    identity = undefined;
    onChange({ name: selected.name });
    try {
      const next = await walletIdentity(selected.provider);
      if (epoch !== version) return;
      if (!next.account) return disconnect();
      identity = next;
      remember(selected.key);
      onChange({ ...next, name: selected.name, provider: selected.provider, connection: version });
    } catch {
      if (epoch === version) onChange({ name: selected.name, error: 'Wallet identity is unavailable.' });
    }
  }

  const listeners = [['accountsChanged', sync], ['chainChanged', sync], ['disconnect', disconnect]];

  return {
    async connect(selected, prompt) {
      if (connecting || current) return;
      connecting = true;
      const version = ++epoch;
      if (prompt) onChange({ name: selected.name });
      try {
        if (prompt) await selected.provider.request({ method: 'eth_requestAccounts' });
        if (version !== epoch) return;
        current = selected;
        for (const [event, handler] of listeners) selected.provider.on?.(event, handler);
        await sync();
      } catch (error) {
        if (version === epoch) onChange({ error: walletRejected(error) ?
          'Wallet connection was rejected.' : 'Wallet connection is unavailable.' });
      } finally {
        connecting = false;
      }
    },
    disconnect,
    async switchNetwork() {
      const selected = current;
      if (!identity || !selected) return;
      try {
        await selected.provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: numberToHex(chainId) }] });
        if (current === selected) await sync();
      } catch (error) {
        if (current === selected && identity) onChange({ ...identity, provider: selected.provider, name: selected.name,
          connection: epoch, error: walletRejected(error) ? 'Network switch was rejected.' :
            'Switch to Ethereum Sepolia in your wallet.' });
      }
    },
  };
}

/** Uses injected providers only. Connector names are rendered as text and icons are never loaded. */
export function discoverWallets(host, onChange) {
  const providers = new Map();
  const add = ({ info, provider } = {}) => {
    if (!provider || typeof provider.request !== 'function' || typeof info?.uuid !== 'string' ||
        typeof info.name !== 'string' || typeof info.rdns !== 'string') return;
    for (const [id, known] of providers) {
      if (known.provider !== provider) continue;
      if (id !== 'injected') return;
      providers.delete(id);
    }
    if (providers.has(info.uuid)) return;
    providers.set(info.uuid, { id: info.uuid, key: info.rdns, name: info.name.slice(0, 48), provider });
    onChange([...providers.values()]);
  };
  host.addEventListener('eip6963:announceProvider', event => add(event.detail));
  host.dispatchEvent(new Event('eip6963:requestProvider'));
  const legacy = () => {
    const provider = host.ethereum;
    if (provider) add({ info: { uuid: 'injected', rdns: provider.isMetaMask ? 'io.metamask' : 'injected',
      name: provider.isMetaMask ? 'MetaMask' : 'Browser wallet' }, provider });
  };
  legacy();
  host.addEventListener('ethereum#initialized', legacy, { once: true });
}
