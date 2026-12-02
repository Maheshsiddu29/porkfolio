// Read model over data/demo_run.json. Every value is either a recorded field or a derived value whose arithmetic is
// stated next to it (and repeated in the "How this is computed" details in the UI). Nothing here estimates, prices or
// annualizes anything.

import { big, sum } from './num.js';

export const DEC = { usdc: 6, weth: 18, shares: 12 };
export const SYM = { usdc: 'tUSDC', weth: 'tWETH', shares: 'vault shares' };

/** Fallback commitment state codes (`RuleXLedger.Com.state`), used when the recording has no `parameters`. */
const COMMITMENT_STATE = { 0: 'none or settled', 1: 'reserved', 2: 'filled' };

const ROLE_NAMES = {
  admin: 'Admin',
  lpA: 'LP A',
  lpB: 'LP B',
  lpC: 'LP C',
  controller: 'Lending controller',
  seller: 'Seller (trader)',
  buyer: 'Buyer (trader)',
  poolManager: 'PoolManager',
  usdc: 'TEST USDC token',
  weth: 'TEST WETH token',
  swapRouter: 'PoolSwapTest router',
  claimsRouter: 'PoolClaimsTest router',
  factory: 'ShardFactory',
  router: 'CapitalRouter',
  vault: 'MockLendingVault (ERC-4626)',
  hookA: 'Hook A',
  hookB: 'Hook B',
  shard: 'Rule-X shard',
  sleeve: 'Lending sleeve',
};

const REC_LABELS = {
  freeUsdcPlusPoolsEqualsBacking: 'LP free USDC + USDC in quote pools = shard USDC backing',
  physicalCoversBackingPlusOwedUsdc: 'Shard PoolManager USDC claims ≥ USDC backing + owed',
  physicalCoversBackingPlusOwedWeth: 'Shard PoolManager WETH claims ≥ WETH backing + owed',
  sleeveSharesEqualHolderSum: 'Sleeve accounted shares = sum of LP lending shares',
  sleevePrincipalEqualsHolderSum: 'Sleeve principal = sum of LP lending principal',
  physicalSharesCoverAccounted: 'Vault shares held by sleeve ≥ accounted shares',
  exposureEqualsPrincipal: 'Factory vault exposure = sleeve principal',
};

export function recLabel(key) {
  return REC_LABELS[key] || key;
}

export function buildModel(run) {
  const env = run.environment || {};
  const addresses = run.addresses || {};
  const stages = (run.stages || []).map((s, index) => ({ ...s, index }));

  // Stages carry a unique `id` ("02-clock", "05-clock"); older recordings without one get name#occurrence.
  const seen = {};
  for (const s of stages) {
    seen[s.stage] = (seen[s.stage] || 0) + 1;
    s.occurrence = seen[s.stage];
  }
  for (const s of stages) s.key = s.id || (seen[s.stage] > 1 ? `${s.stage}#${s.occurrence}` : s.stage);
  const parameters = run.parameters || null;
  const build = run.build || null;
  const stateCodes = parameters?.commitmentStateCodes || COMMITMENT_STATE;

  // Refusal checks: top-level `verification` (each with `afterStage`), or per-stage in older recordings.
  const verification = [];
  if (run.verification) {
    for (const [tag, v] of Object.entries(run.verification)) {
      const after = stages.find((s) => s.stage === v.afterStage) || null;
      verification.push({ tag, v, afterStage: after });
    }
  } else {
    for (const s of stages) for (const [tag, v] of Object.entries(s.verification || {})) verification.push({ tag, v, afterStage: null, storedOn: s });
  }

  const lpNames = stages.length ? Object.keys(stages[stages.length - 1].state?.lps || {}) : [];
  const roleOf = {};
  for (const [k, v] of Object.entries(addresses)) {
    if (typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v)) roleOf[v.toLowerCase()] = ROLE_NAMES[k] || k;
  }

  const baselineIndex = stages.findIndex((s) => s.stage === 'deposits');

  function find(name, occurrence = 1) {
    return stages.find((s) => s.stage === name && s.occurrence === occurrence) || null;
  }

  function role(addr, contractName) {
    if (!addr) return '—';
    const r = roleOf[String(addr).toLowerCase()];
    if (r) return r;
    if (contractName) return contractName;
    return null;
  }

  function lpAddress(lp) {
    for (const s of stages) if (s.state?.lps?.[lp]?.address) return s.state.lps[lp].address;
    return addresses['lp' + lp] || null;
  }

  /** Deposits by `lp` after the baseline stage would make the trading-result formula wrong; detect and refuse. */
  function laterDepositStage(lp) {
    const addr = (lpAddress(lp) || '').toLowerCase();
    for (const s of stages) {
      if (s.index <= baselineIndex) continue;
      for (const t of s.transactions || []) {
        if ((t.from || '').toLowerCase() === addr && /^deposit\(uint256,uint256\)/.test(t.function || '')) return s;
      }
    }
    return null;
  }

  /**
   * Per-LP figures at stage i (all raw units).
   *  inShardUsdc   = free.usdc + locked.usdc + committedUsdc + owed[0]     (USDC owned in the shard, open quotes at cost)
   *  lentPrincipal = lending.principal                                     (cost basis of sleeve shares)
   *  lentValue     = lending.conservativeValue                             (min(previewRedeem, convertToAssets))
   *  unrealized    = lentValue − lentPrincipal while shares > 0, else 0
   *  withdrawn     = claims.usdc − claims.usdc at the deposit stage        (PoolManager ERC-6909 claims paid out)
   *  basis         = inShardUsdc + lentPrincipal + withdrawn
   *  deposited     = inShardUsdc + lentPrincipal at the deposit stage
   *  trading       = basis − deposited − lending.realized
   */
  function lp(i, name) {
    const st = stages[i]?.state?.lps?.[name];
    if (!st) return null;
    const owed0 = big(st.owed?.[0]) ?? 0n;
    const owed1 = big(st.owed?.[1]) ?? 0n;
    const free = big(st.free.usdc);
    const locked = big(st.locked.usdc);
    const committed = big(st.committedUsdc);
    const inShardUsdc = free + locked + committed + owed0;
    const lentPrincipal = big(st.lending.principal);
    const shares = big(st.lending.shares);
    const lentValue = big(st.lending.conservativeValue);
    const realized = big(st.lending.realized);
    const unrealized = shares > 0n ? lentValue - lentPrincipal : 0n;
    const out = {
      address: st.address,
      free,
      freeWeth: big(st.free.weth),
      locked,
      lockedWeth: big(st.locked.weth),
      committed,
      owed0,
      owed1,
      leaving: !!st.leaving,
      lotFloorValue: big(st.lotFloorValue),
      shares,
      lentPrincipal,
      lentValue,
      realized,
      unrealized,
      walletUsdc: big(st.wallet.usdc),
      walletWeth: big(st.wallet.weth),
      claimsUsdc: big(st.claims.usdc),
      claimsWeth: big(st.claims.weth),
      inShardUsdc,
      deposited: null,
      withdrawn: null,
      trading: null,
      tradingUnavailable: null,
      entitlement: inShardUsdc + (shares > 0n ? lentValue : 0n),
    };
    if (baselineIndex < 0 || i < baselineIndex) {
      out.tradingUnavailable = 'No deposit recorded yet at this stage.';
      return out;
    }
    const b = stages[baselineIndex].state.lps[name];
    const bOwed = big(b.owed?.[0]) ?? 0n;
    out.deposited = big(b.free.usdc) + big(b.locked.usdc) + big(b.committedUsdc) + bOwed + big(b.lending.principal);
    out.withdrawn = out.claimsUsdc - big(b.claims.usdc);
    out.entitlement += out.withdrawn;
    const later = laterDepositStage(name);
    if (later && later.index <= i) {
      out.tradingUnavailable = `A further deposit was recorded at stage "${later.key}"; the formula assumes one deposit.`;
      return out;
    }
    if (out.freeWeth !== 0n || out.lockedWeth !== 0n || out.owed1 !== 0n || out.claimsWeth !== 0n) {
      out.tradingUnavailable = 'This LP holds TEST WETH, which the dashboard does not convert to USDC.';
      return out;
    }
    out.trading = inShardUsdc + lentPrincipal + out.withdrawn - out.deposited - realized;
    return out;
  }

  /** Shard-wide figures at stage i. USDC partitions sum the per-LP fields; custody and backing are recorded fields. */
  function shard(i) {
    const st = stages[i]?.state;
    if (!st) return null;
    const lps = lpNames.map((n) => st.lps[n]).filter(Boolean);
    const freeSum = sum(lps.map((l) => l.free.usdc));
    const lockedSum = sum(lps.map((l) => l.locked.usdc));
    const committedSum = sum(lps.map((l) => l.committedUsdc));
    const owedSum = big(st.shard.owed.usdc);
    const lentPrincipal = big(st.sleeve.principal);
    const unlocked = freeSum - lockedSum;
    const maxLendPpm = big(st.sleeve.maxLendPpm);
    // Sleeve limit (lending spec section 4): (P + x)·1e6 ≤ maxLendPpm·(U + P), so headroom x = maxLendPpm·(U+P)/1e6 − P.
    const limit = (maxLendPpm * (unlocked + lentPrincipal)) / 10n ** 6n;
    const lendHeadroom = limit > lentPrincipal ? limit - lentPrincipal : 0n;
    const open = (st.commitments || []).filter((c) => big(c.state) !== 0n);
    return {
      st,
      physical: { usdc: big(st.shard.physicalClaims.usdc), weth: big(st.shard.physicalClaims.weth) },
      backing: { usdc: big(st.shard.backing.usdc), weth: big(st.shard.backing.weth) },
      pools: { usdc: big(st.shard.pools.usdc), weth: big(st.shard.pools.weth) },
      owed: { usdc: owedSum, weth: big(st.shard.owed.weth) },
      freeSum,
      lockedSum,
      unlocked,
      committedSum,
      lentPrincipal,
      lentValue: big(st.sleeve.conservativeValue),
      basisTotal: freeSum + committedSum + lentPrincipal + owedSum,
      fundableNow: big(st.shard.fundableNow),
      capacityHint: big(st.shard.capacityHint),
      lendable: big(st.shard.lendable),
      routerWeight: big(st.shard.routerWeight),
      routerTotal: big(st.router.total),
      routerMembers: big(st.router.members),
      lpAccounts: big(st.shard.lpAccounts),
      openCommitments: big(st.shard.openCommitments),
      maxLendPpm,
      lendHeadroom,
      sleeve: st.sleeve,
      vault: { totalAssets: big(st.vault.totalAssets), totalSupply: big(st.vault.totalSupply) },
      factoryExposure: big(st.factoryExposure),
      commitments: st.commitments || [],
      open,
      reconciliation: st.reconciliation || {},
    };
  }

  /** Recorded hook price at stage i in raw USDC per 1 WETH: usdcRawPerWethWei_num · 1e18 / den. Null if not recorded. */
  function hookPrice(i, hook) {
    const p = stages[i]?.state?.hookPrices?.[hook];
    if (!p) return null;
    const num = big(p.usdcRawPerWethWei_num);
    const den = big(p.den);
    if (num === null || !den) return null;
    return (num * 10n ** BigInt(DEC.weth)) / den;
  }

  /** Hook whose pool a swap went through: the hooks field (last member) of the PoolKey in the decoded arguments. */
  function swapHook(t) {
    if (!/^swap\(/.test(t.function || '') || !Array.isArray(t.arguments)) return null;
    const key = String(t.arguments[0] || '');
    const m = key.match(/(0x[0-9a-fA-F]{40})\)\s*$/);
    if (!m) return null;
    const addr = m[1].toLowerCase();
    for (const [k, v] of Object.entries(addresses)) if (/^hook[A-Z]$/.test(k) && String(v).toLowerCase() === addr) return k;
    return null;
  }

  function stateLabel(code) {
    const c = String(big(code));
    return stateCodes[c] ? stateCodes[c].charAt(0).toUpperCase() + stateCodes[c].slice(1) : `Code ${c}`;
  }

  /** Fill price of a filled quote in raw USDC per 1 WETH: q · 1e18 / poolWeth. Null when not derivable. */
  function quotePrice(c) {
    const q = big(c.q);
    const w = big(c.poolWeth);
    if (!q || !w || big(c.poolUsdc) !== 0n) return null;
    return (q * 10n ** BigInt(DEC.weth)) / w;
  }

  /**
   * Settlement observed between stage i−1 and stage i: WETH left the quote pools and USDC backing rose.
   * price = ΔUSDC backing · 1e18 / ΔWETH in pools (raw USDC per 1 WETH); surplus = ΔUSDC backing − USDC committed.
   */
  function settlementAt(i) {
    if (i <= 0) return null;
    const a = shard(i - 1);
    const b = shard(i);
    const wethOut = a.pools.weth - b.pools.weth;
    if (wethOut <= 0n || b.open.length >= a.open.length) return null;
    const usdcIn = b.backing.usdc - a.backing.usdc;
    const committedClosed = a.committedSum - b.committedSum;
    return {
      wethOut,
      usdcIn,
      committedClosed,
      surplus: usdcIn - committedClosed,
      price: (usdcIn * 10n ** BigInt(DEC.weth)) / wethOut,
      closed: a.open.filter((c) => !b.open.some((d) => d.hook === c.hook && big(d.k) === big(c.k))),
    };
  }

  /** Simulated vault income at stage i: the rise in vault totalAssets while sleeve principal is unchanged. */
  function vaultIncomeAt(i) {
    if (i <= 0) return null;
    const a = shard(i - 1);
    const b = shard(i);
    if (a.lentPrincipal !== b.lentPrincipal) return null;
    const d = b.vault.totalAssets - a.vault.totalAssets;
    return d !== 0n ? d : null;
  }

  /** Stage at which the vault income was recorded (first stage with a vault totalAssets rise at fixed principal). */
  function incomeStage() {
    for (let i = 1; i < stages.length; i++) if (vaultIncomeAt(i)) return i;
    return -1;
  }

  /** First stage index at or before `i` whose value of fn(stage) equals fn(i): when a value was last changed. */
  function lastChanged(i, fn) {
    let j = i;
    while (j > 0 && fn(j - 1) === fn(i)) j--;
    return j;
  }

  return {
    run,
    env,
    parameters,
    build,
    verification,
    hookPrice,
    swapHook,
    stateLabel,
    addresses,
    stages,
    lpNames,
    baselineIndex,
    find,
    role,
    lpAddress,
    lp,
    shard,
    quotePrice,
    settlementAt,
    vaultIncomeAt,
    incomeStage,
    lastChanged,
  };
}
