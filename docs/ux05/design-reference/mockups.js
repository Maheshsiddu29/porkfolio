/* Porkfolio UX-05 mockups v2. Each frame is a <section class="frame"> with data-name (PNG file name) and a fixed size.
   Every value is an ILLUSTRATIVE FIXTURE (see the guide's fixture page), not live data.
   Fixture: oracle mid 1 pETH = 2,500 pUSD (valid); reserve 100,000 pUSD + 10 pETH; committed 25,000 pUSD original
   funding; fundable 72,000 pUSD (part of free, never added); LP 10,000 pUSD + 2 pETH deposited. */
(function () {
  // ------------------------------------------------------------ icons (24 grid, 1.7 stroke, round)
  const I = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
  const ic = {
    pig: `<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 15C6 10 11 7.5 17 8l5-3 .1 5.3c2 .9 3.2 2.5 3.9 4.7h2v5l-3.8 1.3-2.4 4.2h-3l-.5-2.2c-2 .5-4.3.5-6.5 0l-1 2.2H8L7 21c-1.3-1.3-1.8-3.3-1.5-6Z"/><path d="M5.5 16c-2 1-3.7-.3-3.3-2M11.5 11.5c1.6-.6 3.2-.8 5-.6"/><circle cx="22" cy="14.4" r="1" fill="currentColor" stroke="none"/></svg>`,
    swap: I('<path d="M7 7h11l-3-3M17 17H6l3 3"/>'),
    plus: I('<path d="M12 5v14M5 12h14"/>'),
    down: I('<path d="M12 5v14M6 13l6 6 6-6"/>'),
    up: I('<path d="M12 19V5M6 11l6-6 6 6"/>'),
    wallet: I('<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3"/><rect x="4" y="8" width="16" height="11" rx="2.5"/><path d="M16 13.5h1.5"/>'),
    check: I('<path d="M5 12.5l4.2 4.2L19 7"/>'),
    checkc: I('<circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.8 2.8L16.5 9.4"/>'),
    clock: I('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    alert: I('<path d="M12 4 3 19h18L12 4Z"/><path d="M12 10v4M12 16.5v.5"/>'),
    info: I('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.5"/>'),
    refresh: I('<path d="M20 11a8 8 0 0 0-14.3-4.6L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.6L20 16M20 20v-4h-4"/>'),
    ext: I('<path d="M14 5h5v5M19 5l-8 8M17 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h4"/>'),
    chevd: I('<path d="M6 9l6 6 6-6"/>'),
    chevr: I('<path d="M9 6l6 6-6 6"/>'),
    gear: I('<circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M4.2 7.5l1.7 1M18.1 15.5l1.7 1M4.2 16.5l1.7-1M18.1 8.5l1.7-1"/>'),
    filter: I('<path d="M4 6h16M7 12h10M10 18h4"/>'),
    x: I('<path d="M6 6l12 12M18 6 6 18"/>'),
    recycle: I('<path d="M7 19h10l2-4M5 15l-1-2 4-7M15 5h-4l-1 2M17 9l2 4"/><path d="M8 6l-2 0 0-2M19 13l0 2-2 0M7 21l-2-2 2-2"/>'),
    shield: I('<path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6l-7-3Z"/><path d="M9 12l2 2 4-4"/>'),
    key: I('<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l2 2"/>'),
    receipt: I('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6M9 12h4"/>'),
    layers: I('<path d="M12 4 3 9l9 5 9-5-9-5Z"/><path d="M3 14l9 5 9-5"/>'),
    signal: I('<path d="M5 18v-3M10 18v-7M15 18V8M20 18V5"/>'),
    cloudoff: I('<path d="M3 3l18 18"/><path d="M8 8.5A5 5 0 0 0 7 18h10.5M12.5 6.2A5.5 5.5 0 0 1 18 11.5a4 4 0 0 1 2.5 5.2"/>'),
    docs: I('<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4M10 12h5M10 16h5"/>'),
    deposit: I('<path d="M12 4v10M8 10l4 4 4-4"/><path d="M5 16v3h14v-3"/>'),
    withdraw: I('<path d="M12 14V4M8 8l4-4 4 4"/><path d="M5 16v3h14v-3"/>'),
    convert: I('<circle cx="8" cy="8" r="4"/><circle cx="16" cy="16" r="4"/><path d="M13 5h3a3 3 0 0 1 3 3M11 19H8a3 3 0 0 1-3-3"/>'),
    lock: I('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
    dots: I('<circle cx="6" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="18" cy="12" r="1"/>'),
  };
  const usd = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M15.5 8.5c-.7-1-2-1.5-3.5-1.5-2 0-3.5 1-3.5 2.5s1.4 2.1 3.5 2.5 3.5 1 3.5 2.5-1.5 2.5-3.5 2.5c-1.6 0-2.9-.6-3.6-1.7M12 5v14"/></svg>`;
  const eth = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3 6.5 12 12 15.2 17.5 12 12 3Z" opacity=".95"/><path d="M12 16.3 6.5 13.1 12 21l5.5-7.9-5.5 3.2Z" opacity=".75"/></svg>`;
  const tokIc = (t, sm = '') => `<span class="tok-ic ${t === 'pUSD' ? 'usd' : 'eth'} ${sm}">${t === 'pUSD' ? usd : eth}</span>`;
  const tok = (t, chev = false) => `<span class="tok">${tokIc(t)}${t}${chev ? `<span style="width:14px;color:var(--text-2)">${ic.chevd}</span>` : ''}</span>`;
  const coin = (size, css) => `<div class="coin" style="width:${size}px;height:${size}px;${css}"><div class="face">${ic.pig}</div></div>`;
  const hookDot = h => `<span class="tag-hook"><i style="background:${h === 'A' ? 'var(--s1)' : 'var(--s2)'}"></i>Hook ${h}</span>`;
  const nopin = html => html.replace(/ data-pin="\d+"/g, '');
  const pin = (n, x, y) => `<span class="pin" style="left:${x}px;top:${y}px">${n}</span>`;

  function nav(active, { wallet = '0x3A04…3648', net = 'ok', mobile = false } = {}) {
    const items = ['Overview', 'Trade', 'Liquidity', 'Activity', 'Docs'];
    return `<header class="nav glass">
      <div class="brand"><span class="mark">${ic.pig}</span>Porkfolio</div>
      <nav class="links">${items.map(i => `<a class="${i === active ? 'on' : ''}">${i}</a>`).join('')}</nav>
      <div class="right"><span class="net"><span class="dot ${net === 'ok' ? '' : net}"></span>Ethereum Sepolia</span>
        ${wallet ? `<span class="btn secondary sm" style="gap:8px"><span class="dot" style="background:var(--action);box-shadow:none"></span>${wallet}</span>`
          : `<span class="btn primary sm">${ic.wallet}Connect Wallet</span>`}</div>
    </header>`;
  }
  const footer = `<div class="wrap" style="display:flex;justify-content:space-between;padding:22px 0 26px;color:var(--text-3);font-size:12px">
    <span>Ethereum Sepolia · pUSD and pETH are test assets with no value</span><span class="illus">Illustrative data</span></div>`;
  const pageHead = (title, sub, actions = '') => `<div class="wrap" style="display:flex;align-items:flex-end;justify-content:space-between;margin:34px auto 22px">
    <div><h1 class="h1">${title}</h1><p class="muted" style="margin:6px 0 0;font-size:15px">${sub}</p></div><div style="display:flex;gap:10px">${actions}</div></div>`;

  // ------------------------------------------------------------ charts (SVG)
  function stepArea(points, { w = 520, h = 150, color = 'var(--s1)', labels = [], ticks = [] } = {}) {
    const max = Math.max(...points), min = Math.min(...points) * 0.92;
    const X = i => 40 + (w - 52) * i / (points.length - 1);
    const Y = v => 12 + (h - 40) * (1 - (v - min) / (max - min));
    let d = `M${X(0)},${Y(points[0])}`;
    points.forEach((v, i) => { if (i) d += `H${X(i)}V${Y(v)}`; });
    const area = `${d}V${h - 28}H${X(0)}Z`;
    const id = 'g' + Math.random().toString(36).slice(2, 7);
    return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block">
      <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".28"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
      ${ticks.map(([v, t]) => `<line x1="40" x2="${w - 12}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--grid)"/><text x="32" y="${Y(v) + 4}" text-anchor="end" fill="var(--text-3)" font-size="11">${t}</text>`).join('')}
      <path d="${area}" fill="url(#${id})"/><path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>
      <circle cx="${X(points.length - 1)}" cy="${Y(points.at(-1))}" r="4.5" fill="${color}" stroke="#1A1116" stroke-width="2"/>
      ${labels.map(([i, t]) => `<text x="${X(i)}" y="${h - 8}" text-anchor="${i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}" fill="var(--text-3)" font-size="11">${t}</text>`).join('')}
    </svg>`;
  }
  function stacked(a, b, { w = 560, h = 170, labels = [] } = {}) {
    const max = Math.max(...a.map((v, i) => v + b[i]));
    const n = a.length, step = (w - 48) / n, bw = Math.min(16, step - 4);
    const Y = v => (h - 34) * v / max;
    const cols = a.map((va, i) => {
      const x = 40 + i * step + (step - bw) / 2, base = h - 26;
      const ha = Y(va), hb = Y(b[i]);
      const r = 4;
      const top = (y, hh) => `M${x},${y + hh}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${y + hh}Z`;
      return `${ha ? `<path d="${hb ? `M${x},${base}V${base - ha}H${x + bw}V${base}Z` : top(base - ha, ha)}" fill="var(--s1)"/>` : ''}
        ${hb ? `<path d="${top(base - ha - (ha ? 2 : 0) - hb, hb)}" fill="var(--s2)"/>` : ''}`;
    }).join('');
    const grid = [0, max / 2, max].map(v => `<line x1="40" x2="${w - 8}" y1="${h - 26 - Y(v)}" y2="${h - 26 - Y(v)}" stroke="var(--grid)"/><text x="32" y="${h - 22 - Y(v)}" text-anchor="end" fill="var(--text-3)" font-size="11">${Math.round(v)}</text>`).join('');
    return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block">${grid}${cols}
      ${labels.map(([i, t]) => `<text x="${40 + i * step + step / 2}" y="${h - 6}" text-anchor="middle" fill="var(--text-3)" font-size="11">${t}</text>`).join('')}</svg>`;
  }

  // ------------------------------------------------------------ shared blocks
  const reserveHero = (big = true, pinNo = 1) => `<section class="rose" data-pin="${pinNo}" style="padding:30px 34px;min-height:${big ? 300 : 250}px;display:flex;flex-direction:column;justify-content:space-between">
    ${coin(big ? 230 : 170, `right:-30px;top:-34px`)}
    <div style="position:relative;z-index:1">
      <div style="display:flex;align-items:center;gap:10px"><span class="h3" style="font-size:16px">Total shared reserve</span><span class="chip rose-chip">Oracle mid · valid</span></div>
      <div class="display" style="margin-top:12px">125,000 <small>pUSD equiv.</small></div>
      <p class="muted" style="margin:6px 0 0;max-width:430px">100,000 pUSD + 10 pETH at 1 pETH = 2,500 pUSD. One reserve funds both hooks.</p>
    </div>
    <div class="rule" style="position:relative;z-index:1;display:flex;align-items:center;justify-content:space-between;padding-top:16px;margin-top:18px">
      <span class="muted" style="font-size:13px">Verified at block <b style="color:var(--plum)">12,271,486</b> · 14:32 UTC</span>
      <span style="display:flex;gap:8px"><span class="btn plum sm">${ic.swap}Trade</span><span class="btn plum sm">${ic.plus}Add liquidity</span></span>
    </div></section>`;

  const sharedDiagram = `<section class="glass" style="padding:26px 28px" data-pin="2">
    <div style="display:flex;justify-content:space-between;align-items:center"><span class="h2">One reserve, two hooks</span><span class="chip neutral">Last 24 hours</span></div>
    <div style="position:relative;display:grid;grid-template-columns:150px 1fr 150px;align-items:center;height:170px;margin-top:10px">
      <div class="glass card" style="padding:12px 14px;position:relative;z-index:2">${hookDot('A')}<div class="faint" style="font-size:12px;margin-top:2px">Exact input</div><div class="num" style="font-weight:600;margin-top:6px">31 trades</div></div>
      <div style="position:relative;height:100%">
        <svg viewBox="0 0 240 170" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%">
          <line x1="0" y1="85" x2="80" y2="85" stroke="var(--s1)" stroke-width="2"/><line x1="160" y1="85" x2="240" y2="85" stroke="var(--s2)" stroke-width="2"/></svg>
        <div style="position:absolute;left:50%;top:50%;width:132px;height:132px;transform:translate(-50%,-50%);border-radius:50%;box-shadow:0 0 0 1px rgba(255,214,230,.14),0 0 0 18px rgba(255,214,230,.03)"></div>
        ${coin(96, 'left:calc(50% - 48px);top:37px;transform:none')}</div>
      <div class="glass card" style="padding:12px 14px;position:relative;z-index:2">${hookDot('B')}<div class="faint" style="font-size:12px;margin-top:2px">Exact output</div><div class="num" style="font-weight:600;margin-top:6px">17 trades</div></div>
    </div>
    <div class="cap" style="text-align:center;margin:-4px 0 14px">Shared reserve · not two pools</div>
    <div><div class="label" style="margin-bottom:8px">pUSD each hook drew from the shared reserve</div>
      <div class="bar"><i style="width:60%;background:var(--s1)"></i><i style="width:40%;background:var(--s2)"></i></div>
      <div class="legend" style="margin-top:10px"><span><i style="background:var(--s1)"></i>Hook A <b>43,200 pUSD</b></span><span><i style="background:var(--s2)"></i>Hook B <b>28,800 pUSD</b></span></div></div>
  </section>`;

  const metrics = `<section class="glass" data-pin="3" style="display:grid;grid-template-columns:repeat(4,1fr);padding:22px 8px">
    ${[['Fundable now', '72,000', 'pUSD', 'Part of free capital, after risk limits'], ['Committed capital', '25,000', 'pUSD', 'Original funding of open trades'],
      ['Liquidity providers', '24', 'of 32 slots', 'Active LP accounts'], ['Open commitments', '8', '5 Hook A · 3 Hook B', 'Awaiting recycle or recovery']].map(([l, v, u, s], i) =>
      `<div style="padding:0 22px;${i ? 'border-left:1px solid var(--line)' : ''}"><div class="label">${l}</div><div class="value num" style="margin-top:6px">${v} <small>${u}</small></div><div class="faint" style="font-size:12px;margin-top:4px">${s}</div></div>`).join('')}
  </section>`;

  const allocation = `<section class="glass" data-pin="4" style="padding:24px 28px">
    <div style="display:flex;justify-content:space-between;align-items:center"><span class="h2">Capital allocation</span><span class="faint" style="font-size:12px">Block 12,271,486</span></div>
    <div style="margin-top:18px"><div style="display:flex;justify-content:space-between"><span class="label">pUSD funding · committed vs free</span><b class="num">20% committed</b></div>
      <div class="bar" style="margin-top:8px;height:12px"><i style="width:20%;background:var(--s2)"></i><i style="width:80%;background:var(--s1)"></i></div>
      <div class="bar" style="margin-top:6px;height:6px;background:transparent"><i style="margin-left:20%;width:57.6%;" class="hatch"></i></div>
      <div class="legend" style="margin-top:12px"><span><i style="background:var(--s2)"></i>Committed <b>25,000</b></span><span><i style="background:var(--s1)"></i>Free <b>100,000</b></span><span><i class="hatch"></i>Fundable now <b>72,000</b> · part of free, not added</span></div></div>
    <hr class="divider" style="margin:20px 0">
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:22px">
      <div><div style="display:flex;align-items:center;gap:8px">${tokIc('pUSD', 'sm')}<span class="label">pUSD held · <b style="color:var(--text)">100,000</b></span></div>
        <div class="bar" style="margin-top:9px"><i style="width:98.5%;background:var(--s1)"></i><i style="width:1.5%;background:var(--s4)"></i></div>
        <div class="legend" style="margin-top:9px"><span><i style="background:var(--s1)"></i>LP unlocked 98,500</span><span><i style="background:var(--s4)"></i>Queued exits 1,500</span></div></div>
      <div><div style="display:flex;align-items:center;gap:8px">${tokIc('pETH', 'sm')}<span class="label">pETH held · <b style="color:var(--text)">10</b></span></div>
        <div class="bar" style="margin-top:9px"><i style="width:20%;background:var(--s1)"></i><i style="width:80%;background:var(--s2)"></i></div>
        <div class="legend" style="margin-top:9px"><span><i style="background:var(--s1)"></i>LP balances 2</span><span><i style="background:var(--s2)"></i>Commitment pools 8</span></div></div>
    </div></section>`;

  const reserveHistory = `<section class="glass" data-pin="5" style="padding:24px 28px">
    <div style="display:flex;justify-content:space-between;align-items:center"><span class="h2">Reserve balance</span><span class="seg"><b>24 h</b><b class="on">All</b></span></div>
    <p class="faint" style="margin:4px 0 12px;font-size:12px">Rebuilt from every transfer and matched to the on-chain balance. Each token on its own scale.</p>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:18px">
      <div><div class="label">pUSD · <b style="color:var(--text)">100,000</b></div>${stepArea([62, 62, 88, 88, 91, 95, 94, 97, 100, 100, 100], { w: 300, h: 140, ticks: [[60, '60K'], [100, '100K']], labels: [[0, '02 Dec'], [10, 'Now']] })}</div>
      <div><div class="label">pETH · <b style="color:var(--text)">10</b></div>${stepArea([2, 2, 3.4, 5, 5.2, 7, 6.1, 8.3, 9.2, 10, 10], { w: 300, h: 140, color: 'var(--s2)', ticks: [[2, '2'], [10, '10']], labels: [[0, '02 Dec'], [10, 'Now']] })}</div>
    </div></section>`;

  const activityChart = `<section class="glass" data-pin="6" style="padding:24px 28px">
    <div style="display:flex;justify-content:space-between;align-items:center"><span class="h2">Trading activity</span><span class="seg"><b class="on">24 h</b><b>All</b></span></div>
    <div class="legend" style="margin:10px 0 6px"><span><i style="background:var(--s1)"></i>Hook A</span><span><i style="background:var(--s2)"></i>Hook B</span><span class="faint">Trades per hour</span></div>
    ${stacked([1, 0, 2, 1, 3, 1, 0, 2, 4, 2, 1, 0, 1, 2, 3, 1, 2, 0, 1, 1, 2, 0, 1, 1], [0, 1, 1, 0, 1, 2, 1, 0, 1, 1, 2, 1, 0, 1, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1], { w: 560, h: 170, labels: [[0, '15:00'], [8, '23:00'], [16, '07:00'], [23, 'Now']] })}
  </section>`;

  const network = `<section class="glass" data-pin="7" style="padding:24px 28px">
    <div style="display:flex;justify-content:space-between;align-items:center"><span class="h2">Network snapshot</span><span class="chip ok">${ic.check}Verified</span></div>
    <dl class="kv" style="margin:16px 0 0">
      <div><dt>Network</dt><dd>Ethereum Sepolia</dd></div><div><dt>Snapshot</dt><dd>Block 12,271,486 · 14:32 UTC</dd></div>
      <div><dt>Oracle reference</dt><dd>2,500 pUSD / pETH · valid</dd></div><div><dt>Lending</dt><dd>Inactive on this deployment</dd></div>
      <div><dt>History indexed</dt><dd>Complete since 02 Dec</dd></div></dl></section>`;

  // ------------------------------------------------------------ 01 Overview
  const overview = `<div class="app" style="width:1440px">${nav('Overview')}
    ${pageHead('Overview', 'Shared liquidity across both Uniswap v4 hooks.', `<span class="chip neutral" style="height:32px">Illustrative data</span>`)}
    <div class="wrap" style="display:grid;grid-template-columns:1.25fr 1fr;gap:20px">${reserveHero()}${sharedDiagram}</div>
    <div class="wrap" style="margin-top:20px">${metrics}</div>
    <div class="wrap" style="display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-top:20px">${allocation}${reserveHistory}</div>
    <div class="wrap" style="display:grid;grid-template-columns:1.3fr 1fr;gap:20px;margin-top:20px">${activityChart}${network}</div>
    ${footer}
    </div>`;

  // ------------------------------------------------------------ 02 Trade
  const ticket = (opts = {}) => `<section class="glass" style="padding:22px;width:${opts.w ?? 480}px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px"><span class="h2" style="font-size:20px">Swap</span>
      <span style="display:flex;gap:8px;align-items:center"><span class="chip neutral">Slippage 0.50%</span><span class="icon-btn">${ic.gear}</span></span></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px">
      <div class="radio-card on" data-pin="1"><span class="radio"></span><div><div class="h3">Hook A</div><div class="faint" style="font-size:12px">Exact input</div></div></div>
      <div class="radio-card"><span class="radio"></span><div><div class="h3">Hook B</div><div class="faint" style="font-size:12px">Exact output</div></div></div></div>
    <div class="field" data-pin="2"><div class="row"><span class="label">You pay</span><span class="label">Balance ${opts.bal ?? '4.2'} pETH · <b style="color:var(--action)">Max</b></span></div>
      <div class="row" style="margin-top:6px"><span class="amount num ${opts.empty ? 'placeholder' : ''}">${opts.empty ? '0.0' : opts.pay ?? '0.5'}</span>${tok('pETH')}</div></div>
    <div style="display:grid;place-items:center;margin:-10px 0;position:relative;z-index:2"><span class="icon-btn" style="background:#1d1218">${ic.down}</span></div>
    <div class="field"><div class="row"><span class="label">You receive (estimate)</span><span class="label">Balance 12,500 pUSD</span></div>
      <div class="row" style="margin-top:6px"><span class="amount num ${opts.empty ? 'placeholder' : ''}">${opts.empty ? '0.0' : opts.get ?? '1,245.00'}</span>${tok('pUSD')}</div></div>
    ${opts.empty || opts.noDetails ? '' : `<dl class="kv" data-pin="3" style="margin:16px 4px;font-size:13px">
      <div><dt>Rate</dt><dd>1 pETH ≈ 2,490 pUSD</dd></div><div><dt>Minimum received</dt><dd>1,238.775 pUSD</dd></div>
      <div><dt>Shared reserve available</dt><dd>72,000 pUSD fundable</dd></div><div><dt>Quote valid for</dt><dd style="color:var(--confirmed)">0:42</dd></div></dl>`}
    ${opts.cta ?? `<span class="btn primary wide">Review swap</span>`}
  </section>`;
  const commitmentCard = (h, id, paid, got, status, opts = {}) => `<article class="glass card" style="padding:18px 20px">
    <div style="display:flex;justify-content:space-between;align-items:center">${hookDot(h)}<span class="faint num">#${id}</span></div>
    <div style="margin-top:10px;font-size:15px;font-weight:560" class="num">${paid} → ${got}</div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px">${status}${opts.action ?? ''}</div>
    ${opts.timer ? `<div class="bar" style="margin-top:12px;height:4px"><i style="width:${opts.timer}%;background:var(--action)"></i></div>` : ''}
  </article>`;
  const trade = `<div class="app" style="width:1440px;height:1000px">${nav('Trade')}
    <div style="display:grid;place-items:center;margin-top:44px">${ticket()}</div>
    <div style="width:860px;margin:30px auto 0" data-pin="4">
      <div style="display:flex;justify-content:space-between;align-items:baseline"><span class="h2">Recent commitments</span><span class="faint" style="font-size:12px">Opened by transactions this wallet sent · relayed trades not included</span></div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-top:12px">
        ${commitmentCard('A', '1,284', '0.5 pETH', '1,245 pUSD', '<span class="chip ok">Open · 7 min left</span>', { action: '<span class="btn secondary sm">Recycle</span>', timer: 70 })}
        ${commitmentCard('B', '612', '0.42 pETH', '1,000 pUSD', '<span class="chip warn">Expired</span>', { action: '<span class="btn secondary sm">Recover</span>' })}
        ${commitmentCard('A', '1,279', '1.0 pETH', '2,476 pUSD', '<span class="chip neutral">Recycled</span>')}
      </div></div>
    </div>`;

  // ------------------------------------------------------------ dialogs (03, 04, 05)
  const behind = (content) => `<div class="app" style="width:1440px;height:900px">${nav('Trade')}<div style="display:grid;place-items:center;margin-top:44px;filter:saturate(.8)">${nopin(content)}</div><div class="scrim"></div>`;
  const stepsBar = (n) => `<div class="steps">${['Approve', 'Authorize', 'Review', 'Confirm'].map((s, i) =>
    `<div class="step ${i < n ? 'done' : i === n ? 'now' : ''}"><i></i>${i < n ? '✓ ' : ''}${s}</div>`).join('')}</div>`;
  const approval = (bounded) => `${behind(ticket())}
    <div class="dialog" style="width:470px">
      <div class="head"><span class="h2">Authorize pETH trading</span><span class="icon-btn">${ic.x}</span></div>
      <div data-pin="1">${stepsBar(1)}</div>
      <p class="muted" style="margin:0 0 16px">Lets the Uniswap router take pETH for this swap through Permit2. Your token approval is already in place.</p>
      <div style="display:grid;gap:10px" data-pin="2">
        <div class="radio-card ${bounded ? '' : 'on'}"><span class="radio"></span><div><div class="h3">Exact amount <span class="chip ok" style="height:20px;margin-left:6px">Recommended</span></div><div class="faint" style="font-size:12px">0.5 pETH · only this swap</div></div></div>
        <div class="radio-card ${bounded ? 'on' : ''}"><span class="radio"></span><div style="flex:1"><div class="h3">Spending cap</div><div class="faint" style="font-size:12px">A bounded amount for several swaps</div>
          ${bounded ? `<div class="input" style="margin-top:10px"><span class="num" style="flex:1">2.0</span>${tokIc('pETH', 'sm')}pETH</div><div class="faint" style="font-size:12px;margin-top:6px">At least the 0.5 pETH this swap needs; at most your 4.2 pETH balance.</div>` : ''}</div></div>
      </div>
      <div class="well" style="padding:14px 16px;margin:16px 0" data-pin="3">
        <dl class="kv" style="font-size:13px"><div><dt>Token</dt><dd><span style="display:inline-flex;gap:6px;align-items:center">${tokIc('pETH', 'sm')}pETH</span></dd></div>
          <div><dt>Spending cap</dt><dd>${bounded ? '2.0 pETH' : '0.5 pETH'}</dd></div><div><dt>Authorization expires</dt><dd>04 Dec 2026 · 15:02 UTC (30 min)</dd></div>
          <div><dt>Spender</dt><dd>Universal Router <span class="faint">via Permit2</span></dd></div></dl></div>
      <span class="btn primary wide">${ic.wallet}Authorize in wallet</span>
      <p class="faint" style="font-size:12px;text-align:center;margin:12px 0 0">Your wallet asks you to confirm. Nothing is sent until you do.</p>
    </div></div>`;
  const review = `${behind(ticket())}
    <div class="dialog">
      <div class="head"><span class="h2">Review swap</span><span class="icon-btn">${ic.x}</span></div>
      ${stepsBar(2)}
      <div class="well" style="padding:16px 18px;display:grid;gap:12px" data-pin="1">
        <div style="display:flex;justify-content:space-between;align-items:center"><span class="muted">You pay</span><span style="display:flex;align-items:center;gap:8px;font-size:20px;font-weight:560" class="num">0.5 ${tokIc('pETH', 'sm')}</span></div>
        <div style="display:flex;justify-content:space-between;align-items:center"><span class="muted">You receive (estimate)</span><span style="display:flex;align-items:center;gap:8px;font-size:20px;font-weight:560" class="num">1,245.00 ${tokIc('pUSD', 'sm')}</span></div></div>
      <dl class="kv" style="margin:16px 4px;font-size:13px" data-pin="2">
        <div><dt>Strategy</dt><dd>${hookDot('A')} <span class="faint">· exact input</span></dd></div>
        <div><dt>Minimum received</dt><dd>1,238.775 pUSD <span class="faint">(0.50% slippage)</span></dd></div>
        <div><dt>Network fee</dt><dd>≈ 0.0006 Sepolia ETH</dd></div>
        <div><dt>Quote valid for</dt><dd style="color:var(--confirmed)">0:38</dd></div></dl>
      <div class="well" data-pin="3" style="padding:12px 16px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center"><span class="muted" style="font-size:13px">Technical details</span><span style="width:16px;color:var(--text-2)">${ic.chevd}</span></div>
      <span class="btn primary wide">Confirm swap</span>
      <p class="faint" style="font-size:12px;text-align:center;margin:12px 0 0">The quote and contracts are checked again before your wallet opens.</p>
    </div></div>`;
  const success = `${behind(ticket())}
    <div class="dialog" style="padding:0;overflow:hidden">
      <div class="rose" data-pin="1" style="border:0;border-radius:0;padding:30px 26px 26px;text-align:center">
        <div style="width:58px;height:58px;margin:0 auto;border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.45);color:#1f6b4b;box-shadow:inset 0 1px 0 #fff">${ic.check.replace('stroke-width="1.7"', 'stroke-width="2.4"').replace('<svg', '<svg width="28"')}</div>
        <div class="h2" style="font-size:20px;margin-top:14px">Swap confirmed</div>
        <div class="display num" style="font-size:40px;line-height:46px;margin-top:6px">1,246.20 <small>pUSD</small></div>
        <div class="muted" style="margin-top:4px">received for 0.5 pETH</div></div>
      <div style="padding:20px 26px 24px">
        <dl class="kv" style="font-size:13px" data-pin="2"><div><dt>Strategy</dt><dd>${hookDot('A')} <span class="faint">· exact input</span></dd></div><div><dt>Commitment</dt><dd>#1,284 · open until 14:44 UTC</dd></div>
          <div><dt>Confirmed</dt><dd>Block 12,271,497 · 14:34 UTC</dd></div><div><dt>Transaction</dt><dd><span class="link">View on Etherscan ${ic.ext}</span></dd></div></dl>
        <div class="well" style="padding:12px 16px;margin:16px 0;display:flex;justify-content:space-between;align-items:center"><span class="muted" style="font-size:13px">Full receipt</span><span style="width:16px;color:var(--text-2)">${ic.chevd}</span></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px" data-pin="3"><span class="btn secondary">${ic.recycle}Recycle commitment</span><span class="btn primary">Done</span></div>
        <p class="faint" style="font-size:12px;margin:12px 0 0;text-align:center">Anyone can recycle this commitment while it is open; it settles to the LPs who funded it.</p></div>
    </div></div>`;

  // ------------------------------------------------------------ 06 Commitments
  const bigCard = (h, id, title, sub, state, deadline, actions, open = false, pinNo = '') => `<article class="glass card" ${pinNo ? `data-pin="${pinNo}"` : ''} style="padding:20px 22px">
    <div style="display:flex;justify-content:space-between;align-items:center">${hookDot(h)}<span class="faint num">Commitment #${id}</span></div>
    <div style="font-size:17px;font-weight:580;margin-top:10px" class="num">${title}</div><div class="faint" style="font-size:12px">${sub}</div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px">${state}<span class="faint" style="font-size:12px">${deadline}</span></div>
    ${actions ? `<div style="display:flex;gap:8px;margin-top:14px">${actions}</div>` : ''}
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;padding-top:12px;border-top:1px solid var(--line)"><span class="muted" style="font-size:13px">Details</span><span style="width:15px;color:var(--text-2);${open ? 'transform:rotate(180deg)' : ''}">${ic.chevd}</span></div>
    ${open ? `<dl class="kv" style="font-size:12.5px;margin-top:10px"><div><dt>Funded by</dt><dd>4 LPs · 1,245 pUSD</dd></div><div><dt>Held now</dt><dd>0.5 pETH in the pool</dd></div><div><dt>Opened</dt><dd>Block 12,271,497</dd></div><div><dt>Key</dt><dd class="mono">0x2ba6…4888 · 1284</dd></div></dl>` : ''}
  </article>`;
  const commitments = `<div class="app" style="width:1440px;height:960px">${nav('Trade')}
    ${pageHead('Commitments', 'Open trades funded by the shared reserve. Anyone may recycle an open one or recover it in kind after its deadline.')}
    <div class="wrap"><div style="display:flex;gap:8px;margin-bottom:16px" data-pin="1"><span class="seg"><b class="on">All 6</b><b>Open 2</b><b>Expired 1</b><b>Cleared 3</b></span></div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:18px">
        ${bigCard('A', '1,284', '0.5 pETH → 1,245 pUSD', 'Hook A · exact input', '<span class="chip ok">Open</span>', 'Deadline 14:44 UTC · 7 min', '<span class="btn primary sm">Recycle</span>', true, 2)}
        ${bigCard('B', '612', '0.42 pETH → 1,000 pUSD', 'Hook B · exact output', '<span class="chip warn">Expired</span>', 'Deadline passed 13:20 UTC', '<span class="btn secondary sm">Recycle</span><span class="btn secondary sm">Recover in kind</span>', false, 3)}
        ${bigCard('A', '1,281', '0.72 pETH → 1,800 pUSD', 'Hook A · exact input', '<span class="chip ok">Open</span>', 'Deadline 14:51 UTC · 14 min', '<span class="btn primary sm">Recycle</span>')}
        ${bigCard('A', '1,279', '1.0 pETH → 2,476 pUSD', 'Hook A · exact input', '<span class="chip neutral">Recycled</span>', 'Settled 13:02 UTC', '', false, 4)}
        ${bigCard('B', '608', '0.4 pETH → 960 pUSD', 'Hook B · exact output', '<span class="chip neutral">Recovered or released</span>', 'No event records which', '')}
        ${bigCard('B', '604', '0.3 pETH → 720 pUSD', 'Hook B · exact output', '<span class="chip neutral">Recycled</span>', 'Settled 11:40 UTC', '')}
      </div>
      <div class="glass card" style="margin-top:18px;padding:14px 18px;display:flex;gap:10px;align-items:center"><span style="width:18px;color:var(--info)">${ic.info}</span><span class="muted" style="font-size:13px">Shown: commitments opened by transactions this wallet sent. Trades sent through a relayer or smart account are not found. A commitment is not owned by the trader; its funders are LPs.</span></div>
    </div></div>`;

  // ------------------------------------------------------------ 07 Liquidity
  const lpHero = `<section class="rose" data-pin="1" style="padding:30px 34px;min-height:290px;display:flex;flex-direction:column;justify-content:space-between">
    ${coin(210, 'right:-30px;top:-30px')}
    <div style="position:relative;z-index:1"><div style="display:flex;align-items:center;gap:10px"><span class="h3" style="font-size:16px">Your liquidity</span><span class="chip rose-chip">Oracle mid · valid</span></div>
      <div class="display num" style="margin-top:12px">15,000 <small>pUSD equiv.</small></div>
      <p class="muted" style="margin:6px 0 0">Free 7,000 pUSD + 2 pETH · Committed 3,000 pUSD</p></div>
    <div class="rule" style="position:relative;z-index:1;display:grid;grid-template-columns:1.35fr 1fr auto;gap:16px;padding-top:16px;margin-top:18px">
      <div><div class="label">Withdrawable now</div><div class="num" style="font-weight:600;font-size:16px;margin-top:2px">5,600 pUSD · 1.6 pETH</div></div>
      <div><div class="label">Next maturity</div><div class="num" style="font-weight:600;font-size:16px;margin-top:2px">in 15 h 12 min</div></div>
      <div style="display:flex;gap:8px;justify-content:flex-end;align-items:end"><span class="btn plum sm">${ic.deposit}Deposit</span><span class="btn plum sm">${ic.withdraw}Withdraw</span></div></div></section>`;
  const lpAlloc = `<section class="glass" data-pin="2" style="padding:24px 28px">
    <span class="h2">Capital allocation</span>
    ${[['pUSD', '10,000', [['Unlocked', 70, 'var(--s1)', '7,000'], ['Committed to open trades', 30, 'var(--s2)', '3,000']], 14, '1,400 pUSD'],
       ['pETH', '2', [['Unlocked', 100, 'var(--s1)', '2']], 20, '0.4 pETH']].map(([t, total, parts, hold, holdTxt]) => `
      <div style="margin-top:18px"><div style="display:flex;align-items:center;gap:8px">${tokIc(t, 'sm')}<span class="label">${t} · <b style="color:var(--text)">${total}</b></span></div>
        <div class="bar" style="margin-top:9px">${parts.map(([, w, c]) => `<i style="width:${w}%;background:${c}"></i>`).join('')}</div>
        <div class="legend" style="margin-top:8px">${parts.map(([n, , c, v]) => `<span><i style="background:${c}"></i>${n} <b>${v}</b></span>`).join('')}</div></div>`).join('')}
    <div class="well" style="padding:14px 16px;margin-top:20px"><div style="display:flex;align-items:center;gap:8px"><span style="width:16px;color:var(--warning)">${ic.lock}</span><span class="h3" style="font-size:13.5px">Maturity hold</span><span class="faint" style="font-size:12px">part of Unlocked · not added</span></div>
      <div class="bar" style="margin-top:10px;height:8px;background:transparent"><i class="hatch" style="width:20%"></i></div>
      <div class="faint" style="font-size:12px;margin-top:8px">1,400 pUSD + 0.4 pETH stay until the newest deposit is 24 hours old.</div></div></section>`;
  const lots = `<section class="glass" data-pin="3" style="padding:24px 28px">
    <div style="display:flex;justify-content:space-between;align-items:center"><span class="h2">Deposit maturity</span><span class="faint" style="font-size:12px">By block time · 24 h per deposit</span></div>
    ${[['Deposit 1', '7,400 pUSD + 1.0 pETH', '03 Dec 09:12 UTC', 100, '<span class="chip ok">Mature</span>'], ['Deposit 2', '2,600 pUSD + 1.0 pETH', '04 Dec 05:44 UTC', 37, '<span class="chip warn">15 h 12 min left</span>']].map(([n, a, t, p, c]) => `
      <div style="margin-top:16px"><div style="display:flex;justify-content:space-between;align-items:center"><div><div class="h3">${n}</div><div class="num" style="font-size:13.5px">${a}</div><div class="faint" style="font-size:12px">Deposited ${t}</div></div>${c}</div>
        <div class="bar" style="margin-top:9px;height:6px"><i style="width:${p}%;background:${p === 100 ? 'var(--confirmed)' : 'var(--action)'}"></i></div></div>`).join('')}
    <p class="faint" style="font-size:12px;margin:14px 0 0">A mature deposit no longer holds a floor. Capital funding open trades stays committed until they settle.</p></section>`;
  const exposures = `<section class="glass" data-pin="4" style="padding:24px 28px">
    <div style="display:flex;justify-content:space-between;align-items:center"><span class="h2">Open trades you fund</span><b class="num">3,000 pUSD</b></div>
    ${[['A', '1,281', '1,800 pUSD', '0.29 pETH in kind now', '<span class="chip ok">Open · 14 min</span>'], ['B', '612', '1,200 pUSD', '0.50 pETH in kind now', '<span class="chip warn">Expired · recoverable</span>']].map(([h, id, p, k, c]) => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:14px 0;border-bottom:1px solid var(--line)"><div>${hookDot(h)} <span class="faint num">#${id}</span><div class="faint" style="font-size:12px">${k}</div></div><div style="text-align:right"><div class="num" style="font-weight:600">${p}</div>${c}</div></div>`).join('')}
    <p class="faint" style="font-size:12px;margin:12px 0 0">These parts add up to your committed 3,000 pUSD.</p></section>`;
  const earnings = `<section class="glass" data-pin="5" style="padding:24px 28px">
    <span class="h2">Results</span>
    <dl class="kv" style="margin-top:14px">
      <div><dt>Net settlement</dt><dd><b class="num" style="color:var(--confirmed)">+38.42 pUSD</b><br><b class="num">−0.0124 pETH</b></dd></div>
      <div><dt>Change in market value</dt><dd class="faint">Not computed</dd></div>
      <div><dt>Lending income</dt><dd><span class="chip neutral">Inactive on Sepolia</span></dd></div>
      <div><dt>Research results</dt><dd class="faint">Simulations only · not realized</dd></div></dl>
    <p class="faint" style="font-size:12px;margin:14px 0 0">Per token, over all indexed blocks: balances + payouts − deposits. Not a dollar profit and not an APY.</p></section>`;
  const liquidity = `<div class="app" style="width:1440px">${nav('Liquidity')}
    ${pageHead('Liquidity', 'Your share of the reserve that funds both hooks.', '<span class="chip neutral" style="height:32px">Block 12,271,486</span>')}
    <div class="wrap" style="display:grid;grid-template-columns:1.2fr 1fr;gap:20px">${lpHero}${lpAlloc}</div>
    <div class="wrap" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:20px;margin-top:20px">${lots}${exposures}${earnings}</div>
    ${footer}</div>`;

  // ------------------------------------------------------------ 08 Deposit / 09 Withdraw
  const lpBehind = (c) => `<div class="app" style="width:1440px;height:900px">${nav('Liquidity')}<div class="wrap" style="display:grid;grid-template-columns:1.2fr 1fr;gap:20px;margin-top:40px">${nopin(lpHero + lpAlloc)}</div><div class="scrim"></div>${c}</div>`;
  const depSteps = (n) => `<div class="steps" style="grid-template-columns:repeat(4,1fr)">${['Amount', 'Approvals', 'Review', 'Confirmed'].map((s, i) =>
    `<div class="step ${i < n ? 'done' : i === n ? 'now' : ''}"><i></i>${s}</div>`).join('')}</div>`;
  const deposit = lpBehind(`<div class="dialog" style="width:480px">
    <div class="head"><span class="h2">Deposit liquidity</span><span class="icon-btn">${ic.x}</span></div>${depSteps(0)}
    <div class="seg" style="margin-bottom:14px" data-pin="1"><b class="on">pUSD</b><b>pETH</b><b>Both</b></div>
    <div class="field"><div class="row"><span class="label">Amount</span><span class="label">Wallet 8,000 pUSD · <b style="color:var(--action)">Max</b></span></div>
      <div class="row" style="margin-top:6px"><span class="amount num">1,000</span>${tok('pUSD')}</div></div>
    <div class="well" data-pin="2" style="padding:14px 16px;margin-top:12px"><div class="label" style="margin-bottom:8px">Where it comes from</div>
      <div class="bar"><i style="width:20%;background:var(--s2)"></i><i style="width:80%;background:var(--s1)"></i></div>
      <div class="legend" style="margin-top:9px"><span><i style="background:var(--s2)"></i>Claims you already hold <b>200</b></span><span><i style="background:var(--s1)"></i>From wallet <b>800</b></span></div></div>
    <div class="well" style="padding:12px 16px;margin-top:12px;display:flex;justify-content:space-between;align-items:center"><span class="muted" style="font-size:13px">Steps your wallet needs · 3 approvals, then deposit</span><span style="width:16px;color:var(--text-2)">${ic.chevd}</span></div>
    <div data-pin="3" style="display:flex;gap:10px;align-items:flex-start;margin:14px 2px"><span style="width:18px;flex:none;color:var(--warning)">${ic.clock}</span><span class="muted" style="font-size:13px">Each deposit is held for 24 hours of block time before it can be withdrawn. Capital that funds open trades returns only when they settle.</span></div>
    <span class="btn primary wide">Continue</span></div>`);
  const withdraw = lpBehind(`<div class="dialog" style="width:480px">
    <div class="head"><span class="h2">Withdraw liquidity</span><span class="icon-btn">${ic.x}</span></div>
    <div class="well" data-pin="1" style="padding:14px 16px"><div class="label">Withdrawable now</div>
      <div style="display:flex;gap:18px;margin-top:6px"><span style="display:flex;gap:8px;align-items:center;font-size:18px;font-weight:580" class="num">${tokIc('pUSD', 'sm')}5,600</span><span style="display:flex;gap:8px;align-items:center;font-size:18px;font-weight:580" class="num">${tokIc('pETH', 'sm')}1.6</span></div></div>
    <div data-pin="2" style="display:grid;grid-template-columns:repeat(4,1fr) 1.2fr;gap:8px;margin:14px 0">${['25%', '50%', '75%', '100%'].map(p => `<span class="btn ${p === '50%' ? 'primary' : 'secondary'} sm">${p}</span>`).join('')}<span class="input" style="height:34px">Custom %</span></div>
    <div class="field"><div class="label">You receive (preview at block 12,271,486)</div>
      <div style="display:flex;justify-content:space-between;margin-top:8px;font-size:22px;font-weight:560" class="num"><span>2,800 pUSD</span><span>0.8 pETH</span></div></div>
    <dl class="kv" data-pin="3" style="margin:14px 4px;font-size:13px"><div><dt>Committed · stays until trades settle</dt><dd>3,000 pUSD</dd></div>
      <div><dt>Held by maturity</dt><dd>1,400 pUSD + 0.4 pETH · 15 h</dd></div><div><dt>Paid as</dt><dd>Claims, then convert to tokens</dd></div></dl>
    <span class="btn primary wide">Review withdrawal</span></div>`);
  const strip = (title, dialogs) => `<div class="app" style="width:1440px;height:660px;padding:30px 36px" aria-label="${title}">
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:26px">${dialogs.map(d => `<div style="position:relative">${d}</div>`).join('')}</div></div>`;
  const mini = (title, steps, body, cta) => `<div class="dialog" style="position:relative;left:auto;top:auto;transform:none;width:100%;min-height:600px">
    <div class="head"><span class="h2" style="font-size:18px">${title}</span><span class="icon-btn">${ic.x}</span></div>${steps}${body}<div style="margin-top:18px">${cta}</div></div>`;
  const depositFlow = strip('Design 08 · deposit approvals, review and receipt', [
    mini('Approve pUSD', depSteps(1), `<div style="display:grid;gap:10px">${[['Approve the claim gateway', '800 pUSD', 'done'], ['Create claims', '800 pUSD', 'now'], ['Approve the shard for claims', '1,000 pUSD', ''], ['Deposit', '1,000 pUSD', '']].map(([s, a, st]) =>
      `<div class="radio-card" style="${st === 'now' ? 'box-shadow:inset 0 0 0 1.5px var(--action)' : ''}"><span style="width:20px;color:${st === 'done' ? 'var(--confirmed)' : st === 'now' ? 'var(--action)' : 'var(--text-3)'}">${st === 'done' ? ic.checkc : ic.clock}</span><div style="flex:1"><div class="h3" style="font-size:14px">${s}</div><div class="faint" style="font-size:12px">${st === 'done' ? 'Confirmed · exact amount' : 'Exact amount'}</div></div><b class="num">${a}</b></div>`).join('')}</div>
      <p class="faint" style="font-size:12px;margin-top:12px">Steps already in place are skipped. Leaving keeps confirmed steps.</p>`, '<span class="btn primary wide">Create claims in wallet</span>'),
    mini('Review deposit', depSteps(2), `<div class="well" style="padding:16px"><div class="label">You deposit</div><div class="display num" style="font-size:34px;line-height:40px;margin-top:4px">1,000 <small>pUSD</small></div>
      <div class="legend" style="margin-top:10px"><span><i style="background:var(--s2)"></i>200 from claims</span><span><i style="background:var(--s1)"></i>800 from wallet</span></div></div>
      <dl class="kv" style="margin:16px 4px;font-size:13px"><div><dt>Into</dt><dd>Shared reserve (both hooks)</dd></div><div><dt>Withdrawable from</dt><dd>24 h after it confirms</dd></div><div><dt>Network fee</dt><dd>≈ 0.0009 Sepolia ETH</dd></div></dl>`,
      '<span class="btn primary wide">Confirm deposit</span>'),
    mini('Deposit confirmed', depSteps(4), `<div class="rose" style="padding:22px;text-align:center;border-radius:20px"><div style="width:48px;height:48px;margin:0 auto;border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.45);color:#1f6b4b">${ic.check.replace('<svg', '<svg width="24"')}</div>
      <div class="display num" style="font-size:32px;line-height:38px;margin-top:10px">1,000 <small>pUSD</small></div><div class="muted">added to the shared reserve</div></div>
      <dl class="kv" style="margin:16px 4px;font-size:13px"><div><dt>Confirmed</dt><dd>04 Dec · 14:40 UTC</dd></div><div><dt>Matures</dt><dd>05 Dec · 14:40 UTC</dd></div><div><dt>Transaction</dt><dd><span class="link">Etherscan ${ic.ext}</span></dd></div></dl>`,
      '<span class="btn primary wide">Done</span>')]);
  const withdrawFlow = strip('Design 09 · withdrawal review, claim conversion and receipt', [
    mini('Review withdrawal', '', `<div class="well" style="padding:16px"><div class="label">You receive (as claims)</div><div style="display:grid;gap:6px;margin-top:8px;font-size:20px;font-weight:560" class="num"><span>2,800 pUSD</span><span>0.8 pETH</span></div></div>
      <dl class="kv" style="margin:16px 4px;font-size:13px"><div><dt>Share</dt><dd>50% of withdrawable</dd></div><div><dt>Committed, stays</dt><dd>3,000 pUSD</dd></div><div><dt>Held by maturity</dt><dd>1,400 pUSD + 0.4 pETH</dd></div></dl>
      <p class="faint" style="font-size:12px">The payout is simulated again before your wallet opens.</p>`, '<span class="btn primary wide">Confirm withdrawal</span>'),
    mini('Convert claims to tokens', '', `<p class="muted" style="margin:0 0 12px;font-size:13px">The withdrawal paid ERC-6909 claims. Convert them to pUSD and pETH in your wallet.</p>
      <div style="display:grid;gap:10px">${[['Approve conversion', '2,800 pUSD claims', 'done'], ['Convert pUSD', '2,800 pUSD', 'now'], ['Convert pETH', '0.8 pETH', '']].map(([s, a, st]) =>
      `<div class="radio-card" style="${st === 'now' ? 'box-shadow:inset 0 0 0 1.5px var(--action)' : ''}"><span style="width:20px;color:${st === 'done' ? 'var(--confirmed)' : st === 'now' ? 'var(--action)' : 'var(--text-3)'}">${st === 'done' ? ic.checkc : ic.clock}</span><div style="flex:1"><div class="h3" style="font-size:14px">${s}</div></div><b class="num">${a}</b></div>`).join('')}</div>`,
      '<span class="btn primary wide">Convert in wallet</span>'),
    mini('Withdrawal complete', '', `<div class="rose" style="padding:22px;text-align:center;border-radius:20px"><div style="width:48px;height:48px;margin:0 auto;border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.45);color:#1f6b4b">${ic.check.replace('<svg', '<svg width="24"')}</div>
      <div class="num" style="font-size:26px;font-weight:560;margin-top:10px">2,800 pUSD · 0.8 pETH</div><div class="muted">now in your wallet</div></div>
      <dl class="kv" style="margin:16px 4px;font-size:13px"><div><dt>Still in the reserve</dt><dd>4,200 pUSD + 1.2 pETH + 3,000 committed</dd></div><div><dt>Transaction</dt><dd><span class="link">Etherscan ${ic.ext}</span></dd></div></dl>`,
      '<span class="btn primary wide">Done</span>')]);

  // ------------------------------------------------------------ 10 Activity
  const row = (icon, color, title, sub, amt, status, hook) => `<div style="display:grid;grid-template-columns:44px 1fr 210px 150px 90px;gap:14px;align-items:center;padding:14px 20px;border-bottom:1px solid var(--line)">
    <span style="width:38px;height:38px;border-radius:12px;display:grid;place-items:center;background:var(--glass-2);color:${color};box-shadow:inset 0 0 0 1px var(--line)"><span style="width:18px">${icon}</span></span>
    <div><div style="font-weight:580">${title}</div><div class="faint" style="font-size:12.5px">${hook ? hookDot(hook) + ' · ' : ''}${sub}</div></div>
    <div class="num" style="text-align:right;line-height:20px">${amt}</div><div style="text-align:right">${status}</div><span class="link" style="justify-content:flex-end;font-size:13px">View ${ic.ext}</span></div>`;
  const activity = `<div class="app" style="width:1440px;height:1080px">${nav('Activity')}
    ${pageHead('Activity', 'Transactions of this wallet on Ethereum Sepolia.', '<span class="seg" data-pin="1"><b class="on">Your wallet</b><b>Deployment evidence</b></span>')}
    <div class="wrap"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
      <span class="seg" data-pin="2"><b class="on">All</b><b>Swaps</b><b>Deposits</b><b>Withdrawals</b><b>Settlements</b><b>Approvals</b></span>
      <span style="display:flex;gap:8px"><span class="btn ghost sm">${ic.filter}All hooks ${ic.chevd}</span><span class="btn ghost sm">Last 7 days ${ic.chevd}</span></span></div>
      <section class="glass" style="padding:6px 0" data-pin="3">
        <div class="cap" style="padding:12px 20px">Today</div>
        ${row(ic.swap, 'var(--s1)', 'Sold pETH for pUSD', '14:34 UTC · commitment #1,284', '<span style="color:var(--confirmed)">+1,246.20 pUSD</span><br><span class="faint">−0.5 pETH</span>', '<span class="chip ok">Confirmed</span>', 'A')}
        <div data-pin="4" style="margin:-6px 20px 10px 78px;padding:14px 16px;border-radius:14px;background:var(--glass-well);box-shadow:inset 0 0 0 1px var(--line);display:grid;grid-template-columns:repeat(4,1fr);gap:12px;font-size:12.5px">
          <div><div class="faint">Rate</div>1 pETH = 2,492.40 pUSD</div><div><div class="faint">Commitment</div>Hook A #1,284 · open</div><div><div class="faint">Block</div>12,271,497</div><div><div class="faint">Sources</div>On-chain · this browser</div></div>
        ${row(ic.key, 'var(--info)', 'Authorize pETH trading', '14:31 UTC · Permit2 · expires 15:02', 'Allowance 0.5 pETH', '<span class="chip ok">Confirmed</span>')}
        ${row(ic.recycle, 'var(--s2)', 'Recycle commitment #612', '13:58 UTC · settled to its funders', '<span class="faint">−1,004.80 pUSD</span><br><span style="color:var(--confirmed)">+0.42 pETH</span>', '<span class="chip ok">Confirmed</span>', 'B')}
        ${row(ic.deposit, 'var(--action)', 'Deposit to the shared reserve', '05:44 UTC · matures 05 Dec 05:44', '<span class="faint">−2,600 pUSD</span><br><span class="faint">−1.0 pETH</span>', '<span class="chip ok">Confirmed</span>')}
        ${row(ic.lock, 'var(--warning)', 'Recover commitment #598 in kind', '04:12 UTC · no on-chain event · seen in this browser', '—', '<span class="chip bad">Reverted</span>', 'B')}
        <div class="cap" style="padding:14px 20px 12px">Yesterday</div>
        ${row(ic.withdraw, 'var(--confirmed)', 'Withdraw from the shared reserve', '22:10 UTC · paid as claims', '<span style="color:var(--confirmed)">+1,200 pUSD</span>', '<span class="chip ok">Confirmed</span>')}
        ${row(ic.convert, 'var(--info)', 'Convert claims to pUSD', '22:12 UTC', '<span style="color:var(--confirmed)">+1,200 pUSD</span>', '<span class="chip ok">Confirmed</span>')}
        <div style="display:flex;justify-content:center;padding:16px"><span class="btn secondary sm">Load more</span></div>
      </section>
      <p class="faint" style="font-size:12px;margin:14px 2px">Complete for blocks 12,259,313 – 12,271,497. Trades sent through a relayer or smart account are not included. Recoveries and reverted transactions appear only if this browser saw them.</p>
    </div></div>`;

  // ------------------------------------------------------------ 11 Reliability states
  const stateCard = (title, body) => `<div class="app" style="height:590px;border-radius:24px;border:1px solid var(--line);padding:22px">${body}</div>`;
  const banner = (tone, icon, title, text, action = '') => `<div class="glass card" style="padding:16px 18px;display:flex;gap:12px;align-items:flex-start;border-color:${tone === 'warn' ? 'rgba(240,194,126,.35)' : tone === 'bad' ? 'rgba(255,150,168,.35)' : 'var(--line)'}">
    <span style="width:20px;flex:none;color:${tone === 'warn' ? 'var(--warning)' : tone === 'bad' ? 'var(--danger)' : 'var(--info)'}">${icon}</span>
    <div style="flex:1"><div class="h3">${title}</div><div class="muted" style="font-size:13px;margin-top:2px">${text}</div>${action ? `<div style="margin-top:10px">${action}</div>` : ''}</div></div>`;
  const miniHero = (value, sub, tone) => `<section class="rose" style="padding:20px 22px;margin-top:14px;${tone === 'stale' ? 'filter:saturate(.55) brightness(.92)' : ''}">${coin(120, 'right:-20px;top:-20px')}
    <div style="position:relative;z-index:1"><div class="h3">Total shared reserve</div><div class="display num" style="font-size:36px;line-height:44px;margin-top:6px">${value}</div><div class="muted" style="font-size:12.5px">${sub}</div></div></section>`;
  const statesTriplet = (name, items) => `<div class="app" style="width:1440px;height:700px;padding:30px 36px" aria-label="${name}">
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:24px">${items.map(([n, t, b]) => `<div><div style="display:flex;gap:10px;align-items:center;margin-bottom:12px"><span class="chip neutral">State ${n}</span><span class="h3">${t}</span></div>${stateCard(t, nopin(b))}</div>`).join('')}</div></div>`;
  const kvMini = (rows) => `<section class="glass card" style="padding:16px 18px;margin-top:14px"><dl class="kv" style="font-size:13px">${rows.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl></section>`;
  const states1 = statesTriplet('Design 11 · network and pricing states', [
    ['01', 'RPC temporarily unavailable', `${banner('bad', ic.cloudoff, 'Can’t reach Sepolia right now', 'We’ll keep trying. Nothing you do here is sent while the network is unreachable.', '<span class="btn secondary sm">' + ic.refresh + 'Try again</span>')}
      <section class="glass card" style="padding:18px;margin-top:14px"><div class="label">Total shared reserve</div><div class="display" style="font-size:36px;line-height:44px;color:var(--text-3)">—</div><div class="faint" style="font-size:12.5px">No verified snapshot yet</div></section>
      ${kvMini([['Fundable now', '—'], ['Committed capital', '—'], ['Status', '<span class="chip bad">Unavailable</span>']])}`],
    ['02', 'Last verified snapshot', `${banner('warn', ic.clock, 'Showing the last verified snapshot', 'Block 12,271,486 · read 14:32 UTC (6 min ago). Refresh before trading; reviews always read the chain again.', '<span class="btn secondary sm">' + ic.refresh + 'Refresh</span>')}
      ${miniHero('125,000 <small>pUSD equiv.</small>', 'As of block 12,271,486', 'stale')}
      ${kvMini([['Fundable now', '72,000 pUSD'], ['Committed capital', '25,000 pUSD'], ['Status', '<span class="chip warn">Stale · 6 min</span>']])}`],
    ['03', 'Stale oracle price', `${banner('warn', ic.signal, 'Price reference is out of date', 'Chain data is live. Combined values and new quotes wait for a fresh price; deposits, withdrawals and recovery still work.')}
      ${miniHero('— <small>pUSD equiv.</small>', '100,000 pUSD + 10 pETH · no combined value without a valid price')}
      ${kvMini([['Fundable now', '72,000 pUSD'], ['Oracle', '<span class="chip warn">Refused · sources stale</span>'], ['Network', '<span class="chip ok">Live</span>']])}`]]);
  const states2 = statesTriplet('Design 11 · trade interruptions', [
    ['04', 'Insufficient liquidity', `${ticket({ w: 'auto', pay: '30', bal: '42.0', get: '74,700.00', noDetails: true, cta: `<div class="glass card" style="padding:12px 14px;margin-bottom:12px;border-color:rgba(240,194,126,.35);display:flex;gap:10px"><span style="width:18px;flex:none;color:var(--warning)">${ic.alert}</span><span style="font-size:13px" class="muted">This needs 74,700 pUSD; the reserve can fund up to <b style="color:var(--text)">72,000 pUSD</b> right now. Lower the amount to continue.</span></div><span class="btn disabled wide">Amount too large</span>` })}`],
    ['05', 'Wallet confirmation rejected', `<div class="dialog" style="position:relative;left:auto;top:auto;transform:none;width:100%">
      <div class="head"><span class="h2" style="font-size:18px">Review swap</span><span class="icon-btn">${ic.x}</span></div>
      ${banner('info', ic.info, 'You declined in your wallet', 'Nothing was sent. Your amounts and approvals are unchanged.')}
      <dl class="kv" style="margin:16px 4px;font-size:13px"><div><dt>You pay</dt><dd>0.5 pETH</dd></div><div><dt>You receive</dt><dd>≈ 1,245.00 pUSD</dd></div><div><dt>Quote valid for</dt><dd style="color:var(--confirmed)">0:31</dd></div></dl>
      <span class="btn primary wide">Try again</span><div style="height:10px"></div><span class="btn ghost wide">Back to swap</span></div>`],
    ['06', 'Expired quote', `<div class="dialog" style="position:relative;left:auto;top:auto;transform:none;width:100%">
      <div class="head"><span class="h2" style="font-size:18px">Review swap</span><span class="icon-btn">${ic.x}</span></div>
      ${banner('warn', ic.clock, 'This quote expired', 'Prices move. Get a fresh quote, then review it again before confirming.')}
      <dl class="kv" style="margin:16px 4px;font-size:13px;opacity:.55"><div><dt>You pay</dt><dd>0.5 pETH</dd></div><div><dt>You receive</dt><dd>≈ 1,245.00 pUSD</dd></div><div><dt>Quote valid for</dt><dd style="color:var(--warning)">Expired</dd></div></dl>
      <span class="btn primary wide">${ic.refresh}Refresh quote</span></div>`]]);
  const skelLine = (w, h = 12, mt = 10) => `<div class="skel" style="width:${w};height:${h}px;margin-top:${mt}px"></div>`;
  const states3 = statesTriplet('Design 11 · history, empty and loading states', [
    ['07', 'Incomplete history', `${banner('warn', ic.layers, 'Some history couldn’t be read', 'Blocks 12,259,313 – 12,259,732 are missing, so totals and charts for that period are hidden. Everything shown is verified.', '<span class="btn secondary sm">' + ic.refresh + 'Retry missing blocks</span>')}
      <section class="glass card" style="padding:16px 18px;margin-top:14px"><div class="h3">Reserve balance</div><div style="height:150px;display:grid;place-items:center;color:var(--text-3);font-size:13px;border:1px dashed var(--line-2);border-radius:14px;margin-top:10px">Not shown until history is complete</div></section>`],
    ['08', 'No liquidity position', `<section class="glass" style="padding:34px 26px;text-align:center;margin-top:10px">${coin(96, 'position:relative;display:block;margin:0 auto;transform:none')}
      <div class="h2" style="margin-top:18px">No liquidity yet</div><p class="muted" style="font-size:13.5px;margin:8px auto 18px;max-width:300px">Deposit pUSD or pETH to fund trades on both hooks. Each deposit is held for 24 hours.</p>
      <span class="btn primary">${ic.deposit}Deposit liquidity</span><p class="faint" style="font-size:12px;margin-top:14px">Checked at block 12,271,486 for this wallet.</p></section>`],
    ['09', 'Loading', `<section class="glass card" style="padding:20px">${skelLine('40%', 12, 0)}${skelLine('70%', 34)}${skelLine('55%', 12)}</section>
      <section class="glass card" style="padding:20px;margin-top:14px;display:grid;grid-template-columns:1fr 1fr;gap:16px">${[0, 1, 2, 3].map(() => `<div>${skelLine('60%', 10, 0)}${skelLine('80%', 20, 8)}</div>`).join('')}</section>
      <section class="glass card" style="padding:20px;margin-top:14px">${skelLine('30%', 12, 0)}<div class="skel" style="height:110px;margin-top:14px;border-radius:12px"></div></section>`]]);

  // ------------------------------------------------------------ 12 Mobile (390 × 844)
  const mnav = (title, wallet = true) => `<div style="display:flex;align-items:center;justify-content:space-between;padding:54px 18px 12px">
    <div class="brand" style="font-size:17px"><span class="mark" style="width:30px;height:30px">${ic.pig}</span>${title}</div>
    ${wallet ? '<span class="btn secondary sm" style="height:32px;padding:0 12px">0x3A04…48</span>' : '<span class="btn primary sm">Connect</span>'}</div>`;
  const tabbar = (on) => `<div class="glass" style="position:absolute;left:12px;right:12px;bottom:14px;height:64px;border-radius:22px;display:grid;grid-template-columns:repeat(4,1fr);align-items:center;text-align:center;font-size:11px">
    ${[['Overview', ic.layers], ['Trade', ic.swap], ['Liquidity', ic.pig], ['Activity', ic.receipt]].map(([n, i]) => `<div style="color:${n === on ? 'var(--text)' : 'var(--text-3)'};display:grid;justify-items:center;gap:3px"><span style="width:20px;${n === on ? 'color:var(--action)' : ''}">${i}</span>${n}</div>`).join('')}</div>`;
  const phone = (inner, tab) => `<div class="app" style="width:390px;height:844px">${nopin(inner)}${tab ? tabbar(tab) : ''}</div>`;
  const mOverview = phone(`${mnav('Porkfolio')}<div style="padding:0 16px;display:grid;gap:12px">
    <section class="rose" style="padding:20px 20px 18px">${coin(130, 'right:-26px;top:-24px')}<div style="position:relative;z-index:1"><div class="h3">Total shared reserve</div>
      <div class="display num" style="font-size:38px;line-height:44px;margin-top:6px">125,000 <small>pUSD eq.</small></div><div class="muted" style="font-size:12.5px">100,000 pUSD + 10 pETH · oracle valid</div>
      <div class="rule" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;padding-top:14px;margin-top:14px"><span class="btn plum sm">${ic.swap}Trade</span><span class="btn plum sm">${ic.plus}Add liquidity</span></div></div></section>
    <section class="glass card" style="padding:16px"><div class="h3">One reserve, two hooks</div><div class="bar" style="margin-top:12px"><i style="width:60%;background:var(--s1)"></i><i style="width:40%;background:var(--s2)"></i></div>
      <div class="legend" style="margin-top:9px"><span><i style="background:var(--s1)"></i>Hook A <b>43,200</b></span><span><i style="background:var(--s2)"></i>Hook B <b>28,800</b></span></div></section>
    <section class="glass card" style="display:grid;grid-template-columns:1fr 1fr;padding:14px 4px">${[['Fundable', '72,000', 'pUSD'], ['Committed', '25,000', 'pUSD'], ['LPs', '24', 'of 32'], ['Open', '8', 'commitments']].map(([l, v, u], i) => `<div style="padding:8px 14px;${i % 2 ? 'border-left:1px solid var(--line)' : ''}"><div class="label">${l}</div><div class="num" style="font-size:19px;font-weight:560">${v} <small class="faint" style="font-size:11px">${u}</small></div></div>`).join('')}</section>
    <section class="glass card" style="padding:16px"><div style="display:flex;justify-content:space-between"><span class="h3">Trading activity</span><span class="faint" style="font-size:12px">24 h</span></div>${stacked([1, 0, 2, 1, 3, 1, 0, 2, 4, 2, 1, 0], [0, 1, 1, 0, 1, 2, 1, 0, 1, 1, 2, 1], { w: 330, h: 110 })}</section></div>`, 'Overview');
  const mTrade = phone(`${mnav('Trade')}<div style="padding:0 12px">${ticket({ w: 'auto' })}</div>`, 'Trade');
  const mLiquidity = phone(`${mnav('Liquidity')}<div style="padding:0 16px;display:grid;gap:12px">
    <section class="rose" style="padding:20px">${coin(120, 'right:-24px;top:-22px')}<div style="position:relative;z-index:1"><div class="h3">Your liquidity</div><div class="display num" style="font-size:36px;line-height:42px;margin-top:6px">15,000 <small>pUSD eq.</small></div>
      <div class="muted" style="font-size:12.5px">Withdrawable now 5,600 pUSD · 1.6 pETH</div>
      <div class="rule" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;padding-top:14px;margin-top:14px"><span class="btn plum sm">${ic.deposit}Deposit</span><span class="btn plum sm">${ic.withdraw}Withdraw</span></div></div></section>
    <section class="glass card" style="padding:16px"><div class="h3">pUSD · 10,000</div><div class="bar" style="margin-top:10px"><i style="width:70%;background:var(--s1)"></i><i style="width:30%;background:var(--s2)"></i></div>
      <div class="legend" style="margin-top:8px"><span><i style="background:var(--s1)"></i>Unlocked 7,000</span><span><i style="background:var(--s2)"></i>Committed 3,000</span></div>
      <div class="h3" style="margin-top:14px">pETH · 2</div><div class="bar" style="margin-top:10px"><i style="width:100%;background:var(--s1)"></i></div>
      <div class="well" style="padding:10px 12px;margin-top:14px;font-size:12px" ><span style="color:var(--warning)">Maturity hold</span> <span class="faint">· 1,400 pUSD + 0.4 pETH for 15 h · part of Unlocked</span></div></section>
    <section class="glass card" style="padding:16px"><div class="h3">Deposit maturity</div>
      <div style="display:flex;justify-content:space-between;margin-top:10px;font-size:13px"><span>Deposit 2 · 2,600 pUSD + 1 pETH</span><span style="color:var(--warning)">15 h</span></div><div class="bar" style="margin-top:8px;height:5px"><i style="width:37%;background:var(--action)"></i></div></section></div>`, 'Liquidity');
  const mActivity = phone(`${mnav('Activity')}<div style="padding:0 16px"><div class="seg" style="width:100%;display:grid;grid-template-columns:1fr 1fr"><b class="on" style="text-align:center">Your wallet</b><b style="text-align:center">Evidence</b></div>
    <div style="display:flex;gap:6px;margin:12px 0;overflow:hidden">${['All', 'Swaps', 'Deposits', 'Withdrawals', 'Settlements'].map((f, i) => `<span class="chip ${i ? 'neutral' : 'rose-chip'}" style="height:30px;${i ? '' : 'background:var(--action);color:var(--action-ink)'}">${f}</span>`).join('')}</div>
    <section class="glass card" style="padding:4px 0">${[[ic.swap, 'var(--s1)', 'Sold pETH for pUSD', 'Hook A · 14:34', '+1,246.20 pUSD'], [ic.key, 'var(--info)', 'Authorize pETH trading', '14:31 · Permit2', '0.5 pETH'], [ic.recycle, 'var(--s2)', 'Recycle #612', 'Hook B · 13:58', '+0.42 pETH'], [ic.deposit, 'var(--action)', 'Deposit', '05:44 · matures tomorrow', '−2,600 pUSD'], [ic.withdraw, 'var(--confirmed)', 'Withdraw', 'Yesterday 22:10', '+1,200 pUSD']].map(([i, c, t, s, a]) => `
      <div style="display:grid;grid-template-columns:36px 1fr auto;gap:12px;align-items:center;padding:12px 14px;border-bottom:1px solid var(--line)"><span style="width:34px;height:34px;border-radius:11px;display:grid;place-items:center;background:var(--glass-2);color:${c}"><span style="width:16px">${i}</span></span>
        <div><div style="font-weight:580;font-size:13.5px">${t}</div><div class="faint" style="font-size:12px">${s}</div></div><div style="text-align:right"><div class="num" style="font-size:13px">${a}</div><span class="chip ok" style="height:20px;font-size:11px">Confirmed</span></div></div>`).join('')}</section>
    <div style="text-align:center;margin-top:12px"><span class="btn secondary sm">Load more</span></div></div>`, 'Activity');
  const sheet = (inner, under) => phone(`${under}<div class="scrim"></div><div style="position:absolute;left:0;right:0;bottom:0;border-radius:28px 28px 0 0;padding:10px 20px 30px;background:rgba(30,18,25,.82);backdrop-filter:blur(30px);-webkit-backdrop-filter:blur(30px);border-top:1px solid var(--line-2);box-shadow:inset 0 1px 0 rgba(255,255,255,.1)">
    <div style="width:40px;height:5px;border-radius:3px;background:rgba(255,255,255,.25);margin:0 auto 16px"></div>${inner}</div>`);
  const tradeUnder = `${mnav('Trade')}<div style="padding:0 12px">${ticket({ w: 'auto' })}</div>`;
  const lpUnder = mLiquidity.replace('<div class="app" style="width:390px;height:844px">', '').replace(/<\/div>$/, '');
  const mApproval = sheet(`<div class="h2" style="font-size:19px">Authorize pETH trading</div><div style="margin-top:14px">${stepsBar(1)}</div>
    <div style="display:grid;gap:10px"><div class="radio-card on"><span class="radio"></span><div><div class="h3">Exact amount</div><div class="faint" style="font-size:12px">0.5 pETH · this swap only</div></div></div>
      <div class="radio-card"><span class="radio"></span><div><div class="h3">Spending cap</div><div class="faint" style="font-size:12px">Bounded amount, expires in 30 min</div></div></div></div>
    <dl class="kv" style="font-size:13px;margin:16px 2px"><div><dt>Token</dt><dd>pETH</dd></div><div><dt>Cap</dt><dd>0.5 pETH</dd></div><div><dt>Expires</dt><dd>15:02 UTC</dd></div></dl>
    <span class="btn primary wide">Authorize in wallet</span>`, tradeUnder);
  const mSuccess = sheet(`<div class="rose" style="padding:22px;text-align:center;border-radius:22px"><div style="width:52px;height:52px;margin:0 auto;border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.45);color:#1f6b4b">${ic.check.replace('<svg', '<svg width="26"')}</div>
      <div class="h3" style="margin-top:10px">Swap confirmed</div><div class="display num" style="font-size:34px;line-height:40px;margin-top:4px">1,246.20 <small>pUSD</small></div><div class="muted" style="font-size:12.5px">for 0.5 pETH · Hook A · #1,284</div></div>
    <dl class="kv" style="font-size:13px;margin:16px 2px"><div><dt>Confirmed</dt><dd>14:34 UTC</dd></div><div><dt>Transaction</dt><dd><span class="link">Etherscan ${ic.ext}</span></dd></div></dl>
    <div style="display:grid;gap:10px"><span class="btn primary wide">Done</span><span class="btn secondary wide">${ic.recycle}Recycle commitment</span></div>`, tradeUnder);
  const mDeposit = sheet(`<div class="h2" style="font-size:19px">Deposit liquidity</div><div style="margin-top:14px">${depSteps(0)}</div>
    <div class="field"><div class="row"><span class="label">Amount</span><span class="label">Wallet 8,000</span></div><div class="row" style="margin-top:6px"><span class="amount num">1,000</span>${tok('pUSD')}</div></div>
    <div class="legend" style="margin:12px 2px"><span><i style="background:var(--s2)"></i>200 from claims</span><span><i style="background:var(--s1)"></i>800 from wallet</span></div>
    <div style="display:flex;gap:10px;margin:4px 2px 16px"><span style="width:18px;flex:none;color:var(--warning)">${ic.clock}</span><span class="muted" style="font-size:12.5px">Held for 24 hours after it confirms.</span></div>
    <span class="btn primary wide">Continue</span>`, lpUnder);
  const mWithdraw = sheet(`<div class="h2" style="font-size:19px">Withdraw liquidity</div>
    <div class="well" style="padding:12px 14px;margin-top:14px"><div class="label">Withdrawable now</div><div class="num" style="font-size:17px;font-weight:580;margin-top:2px">5,600 pUSD · 1.6 pETH</div></div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:12px 0">${['25%', '50%', '75%', '100%'].map(p => `<span class="btn ${p === '50%' ? 'primary' : 'secondary'} sm">${p}</span>`).join('')}</div>
    <div class="field" style="padding:14px"><div class="label">You receive</div><div style="display:flex;justify-content:space-between;font-size:19px;font-weight:560;margin-top:4px" class="num"><span>2,800 pUSD</span><span>0.8 pETH</span></div></div>
    <dl class="kv" style="font-size:12.5px;margin:12px 2px 14px"><div><dt>Committed, stays</dt><dd>3,000 pUSD</dd></div><div><dt>Maturity hold</dt><dd>15 h</dd></div></dl>
    <span class="btn primary wide">Review withdrawal</span>`, lpUnder);

  // ------------------------------------------------------------ design system boards
  const sw = (name, hex, note, light) => `<div class="glass card" style="padding:12px;display:grid;gap:10px"><div style="height:62px;border-radius:12px;background:${hex};box-shadow:inset 0 0 0 1px rgba(255,255,255,.08)"></div>
    <div><div style="font-weight:600;font-size:13px">${name}</div><div class="mono faint">${hex}</div><div class="faint" style="font-size:11.5px">${note}</div></div></div>`;
  const dsColor = `<div class="app" style="width:1440px;height:900px;padding:40px 46px">
    <div class="cap">Materials</div>
    <div style="display:grid;grid-template-columns:1.2fr 1fr 1fr;gap:22px;margin-top:14px">
      <section class="rose" style="padding:24px;min-height:220px">${coin(150, 'right:-20px;top:-20px')}<div style="position:relative;z-index:1"><div class="h3">Pink glass · .rose</div><div class="display" style="font-size:34px;line-height:40px;margin-top:8px">Hero values</div>
        <p class="muted" style="font-size:12.5px;max-width:280px">linear-gradient(118deg, #FBE6EB, #EEC2D1 50%, #CD92AA) + radial #F5CFDE at 82% 10%. Border #F8CDDD. Text #331420 / #4E2C38.</p></div></section>
      <section class="glass" style="padding:24px"><div class="h3">Dark glass · .glass</div><p class="muted" style="font-size:12.5px">Fill rgba(255,232,242,.055), border rgba(255,214,230,.13), backdrop blur 24 px + saturate 140%, top highlight 8% white, radius 28.</p><div class="well" style="padding:12px;margin-top:10px;font-size:12.5px" class="muted">Well · .well · rgba(8,4,7,.42) for inputs and nested values</div></section>
      <section class="dialog" style="position:relative;left:auto;top:auto;transform:none;width:100%;padding:24px"><div class="h3">Dialog glass</div><p class="muted" style="font-size:12.5px">rgba(30,18,25,.72), border rgba(255,214,230,.22), blur 30 px, over a 62% scrim with 6 px blur.</p></section></div>
    <div class="cap" style="margin-top:28px">Palette</div>
    <div style="display:grid;grid-template-columns:repeat(8,1fr);gap:14px;margin-top:14px">
      ${sw('Canvas', '#0B0709', 'Page background + rose/iris glows')}${sw('Text', '#FBF3F6', 'Primary on dark')}${sw('Text 2', '#C9B6BF', 'Secondary, 9.7:1')}${sw('Text 3', '#988690', 'Captions, 5.6:1')}
      ${sw('Action', '#F4A6C4', 'Primary buttons, focus')}${sw('Confirmed', '#8FD9B4', 'Success, gains')}${sw('Warning', '#F0C27E', 'Stale, holds, expiry')}${sw('Danger', '#FF96A8', 'Errors, reverted')}</div>
    <div class="cap" style="margin-top:28px">Chart series · validated on #1A1116 (dataviz validator: all checks pass)</div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr) 2fr;gap:14px;margin-top:14px">
      ${sw('S1 Rose', '#DD5E93', 'Hook A · free · pUSD')}${sw('S2 Iris', '#8473E0', 'Hook B · committed')}${sw('S3 Jade', '#1E9E76', 'Third series only')}${sw('S4 Amber', '#BC7E12', 'Fourth series only')}
      <div class="glass card" style="padding:16px"><div class="h3">Rules</div><p class="muted" style="font-size:12.5px;margin:6px 0 0">Assign in this order; a hook keeps its colour everywhere. pUSD and pETH never share an axis. Overlapping amounts (fundable, maturity hold) use the hatched rose texture on their own row, labelled “part of …, not added”.</p><div class="bar" style="margin-top:10px;height:8px;background:transparent"><i class="hatch" style="width:60%"></i></div></div></div>
  </div>`;
  const dsComp = `<div class="app" style="width:1440px;height:900px;padding:40px 46px">
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:22px">
      <section class="glass" style="padding:24px"><div class="cap">Buttons · 44 px (52 px full width), pill radius</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px"><span class="btn primary">${ic.swap}Primary</span><span class="btn secondary">Secondary</span><span class="btn ghost">Ghost</span><span class="btn disabled">Disabled · says why</span></div>
        <div class="rose" style="padding:14px;margin-top:14px;border-radius:18px;display:flex;gap:10px"><span class="btn plum sm">${ic.swap}On pink glass</span><span class="btn plum sm">${ic.plus}Add liquidity</span></div></section>
      <section class="glass" style="padding:24px"><div class="cap">Status · always a word or icon with the colour</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px"><span class="chip ok">${ic.check}Confirmed</span><span class="chip warn">${ic.clock}Expired</span><span class="chip bad">${ic.alert}Reverted</span><span class="chip info">${ic.info}Pending</span><span class="chip neutral">Cleared</span><span class="chip rose-chip">Oracle valid</span></div>
        <div style="display:flex;gap:14px;margin-top:16px">${hookDot('A')}${hookDot('B')}<span class="net"><span class="dot"></span>Live</span><span class="net"><span class="dot warn"></span>Stale</span><span class="net"><span class="dot bad"></span>Offline</span></div></section>
      <section class="glass" style="padding:24px"><div class="cap">Inputs</div>
        <div class="field" style="margin-top:14px"><div class="row"><span class="label">You pay</span><span class="label">Balance 4.2 pETH · <b style="color:var(--action)">Max</b></span></div><div class="row" style="margin-top:6px"><span class="amount num">0.5</span>${tok('pETH', true)}</div></div>
        <div style="display:flex;gap:10px;margin-top:12px"><span class="input" style="flex:1">Custom %</span><span class="seg"><b class="on">24 h</b><b>7 d</b><b>All</b></span></div>
        <div class="input" style="margin-top:12px;box-shadow:inset 0 0 0 1.5px var(--warning)"><span style="flex:1">120 %</span><span style="color:var(--warning);font-size:12px">Enter 0.01 – 100</span></div></section>
      <section class="glass" style="padding:24px"><div class="cap">Selection, progress, tokens</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px"><div class="radio-card on"><span class="radio"></span><div><div class="h3">Selected</div><div class="faint" style="font-size:12px">1.5 px action ring</div></div></div><div class="radio-card"><span class="radio"></span><div><div class="h3">Default</div><div class="faint" style="font-size:12px">1 px glass line</div></div></div></div>
        <div style="margin-top:14px">${stepsBar(2)}</div><div style="display:flex;gap:10px">${tok('pUSD')}${tok('pETH')}</div></section>
    </div></div>`;

  // ------------------------------------------------------------ mount
  const frames = [
    ['ds-materials', dsColor], ['ds-components', dsComp],
    ['01-overview', overview], ['02-trade', trade], ['03-approval', approval(false)], ['03b-bounded', approval(true)],
    ['04-review', review], ['05-success', success], ['06-commitments', commitments], ['07-liquidity', liquidity],
    ['08-deposit', deposit], ['08b-deposit-flow', depositFlow], ['09-withdraw', withdraw], ['09b-withdraw-flow', withdrawFlow],
    ['10-activity', activity], ['11a-network-states', states1], ['11b-trade-states', states2], ['11c-history-states', states3],
    ['12a-m-overview', mOverview], ['12b-m-trade', mTrade], ['12c-m-liquidity', mLiquidity], ['12d-m-activity', mActivity],
    ['12e-m-approval', mApproval], ['12f-m-success', mSuccess], ['12g-m-deposit', mDeposit], ['12h-m-withdraw', mWithdraw],
  ];
  const strip2 = s => s; // frames are self-contained
  document.getElementById('frames').innerHTML = frames.map(([name, html]) =>
    `<section class="frame" data-name="${name}"><div class="frame-label">${name}.png</div>${strip2(html)}</section>`).join('');
  // Annotation pins sit on the top-left corner of each [data-pin] element, so they follow the layout.
  for (const app of document.querySelectorAll('.frame > .app')) {
    const base = app.getBoundingClientRect();
    for (const el of app.querySelectorAll('[data-pin]')) {
      const r = el.getBoundingClientRect();
      app.insertAdjacentHTML('beforeend', pin(el.dataset.pin, Math.max(6, r.left - base.left - 15), Math.max(6, r.top - base.top - 15)));
    }
  }
})();
