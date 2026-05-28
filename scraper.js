// RugScanner Pro — Page-World Scraper v1
// Runs in MAIN world (page's JS context) so it can read React fiber properties
// from Padre's DOM. Communicates with content.js (isolated world) via custom
// DOM events: 'rs-scrape-request' in, 'rs-scrape-response' out.

(() => {
  'use strict';

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // Padre's holder rows zebra-stripe between two CSS classes. Querying only one
  // gets you every-other-row (rank 1, 3, 5...). Both classes must be included.
  // If Padre adds a new class later, append it here and all extractors below pick it up.
  const ROW_SELECTOR = '[class*="css-1vec7k8"], [class*="css-1f11mw0"]';

  // Matches funder age tokens like "31m", "12d", "1yr", "3mo"
  const FUNDER_AGE_RE = /^\d+(\.\d+)?(s|m|h|d|mo|yr)$/;

  // Wallet software icons in Padre live at /assets/{name}-HASH.png
  const SW_ASSET_RE = /\/assets\/([a-zA-Z0-9_]+?)(?:-[A-Za-z0-9_]+)?\.(png|svg|webp|jpg)$/;

  // ───────────────────────────────────────────────────────────────────
  // Fiber walking — only works in MAIN world
  // ───────────────────────────────────────────────────────────────────

  function getFiberKey(el) {
    return Object.keys(el).find(k => k.startsWith('__reactFiber'));
  }

  function getFiberAddress(el) {
    const fk = getFiberKey(el);
    if (!fk) return null;
    let f = el[fk];
    for (let i = 0; i < 15; i++) {
      if (!f) break;
      const props = f.memoizedProps || f.pendingProps;
      if (props?.address && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(props.address)) {
        return { address: props.address, rank: Math.abs(props.rank || 0) };
      }
      f = f.return;
    }
    return null;
  }

  // ───────────────────────────────────────────────────────────────────
  // DOM extractors
  // ───────────────────────────────────────────────────────────────────

  function findScrollContainer() {
    // Find the scrollable ancestor of an actual holder row. Walk up from a row
    // until we find an element where scrollHeight > clientHeight (meaning it
    // actually has overflow content) AND its computed overflow-y is auto/scroll.
    // This is more reliable than matching CSS classes, which Padre changes.
    const sampleRow = document.querySelector(ROW_SELECTOR);
    if (!sampleRow) return null;
    let el = sampleRow.parentElement;
    for (let i = 0; i < 15 && el; i++) {
      const overflowY = getComputedStyle(el).overflowY;
      const isScrollable = overflowY === 'auto' || overflowY === 'scroll';
      const hasOverflow = el.scrollHeight > el.clientHeight + 5;
      if (isScrollable && hasOverflow) return el;
      el = el.parentElement;
    }
    return null;
  }

  async function ensureHoldersTab() {
    const all = Array.from(document.querySelectorAll('button, div'));
    const btn = all.find(el => /^Holders(\s*\(\d+\))?$/.test(el.textContent?.trim()));
    if (!btn) throw new Error('Holders tab not found');
    const isActive =
      btn.style.color === 'rgb(255, 255, 255)' ||
      btn.className?.includes('active') ||
      btn.getAttribute('aria-selected') === 'true';
    if (!isActive) { btn.click(); await sleep(1000); }
  }

  function extractVisibleAddresses() {
    const map = {};
    const rows = Array.from(document.querySelectorAll(ROW_SELECTOR));
    for (const el of rows) {
      const data = getFiberAddress(el);
      if (data && data.rank > 0) map[data.rank] = data.address;
    }
    return map;
  }

  function extractVisibleSoftware() {
    const map = {};
    const rows = Array.from(document.querySelectorAll(ROW_SELECTOR));
    for (const el of rows) {
      const data = getFiberAddress(el);
      if (!data?.address) continue;
      if (map[data.address]) continue;
      const imgs = el.querySelectorAll('img');
      for (const img of imgs) {
        const sw = parseSoftwareFromSrc(img.getAttribute('src'));
        if (sw) { map[data.address] = sw; break; }
      }
    }
    return map;
  }

  function extractVisibleClocks() {
    const map = {};
    const rows = Array.from(document.querySelectorAll(ROW_SELECTOR));
    for (const el of rows) {
      const data = getFiberAddress(el);
      if (!data?.address) continue;
      if (map[data.address]) continue;
      const n = extractClockNumberFromRow(el);
      if (n > 0) map[data.address] = n;
    }
    return map;
  }

  // Padre marks insider wallets (bought pre-bond / pre-launch) with a ghost icon
  // from the Remix Icon library. The 'remixicon' class is shared by ANY Remix
  // icon, so we identify the ghost by its unique path signature — the first
  // segment of the SVG path's `d` attribute. This is the rounded-body-with-three-eyes
  // shape that Padre tints red (#F87171).
  const GHOST_PATH_SIGNATURE = 'M12 2C16.9706 2 21 6.02944 21 11V18.5';

  function extractVisibleInsiders() {
    const set = new Set();
    const rows = Array.from(document.querySelectorAll(ROW_SELECTOR));
    for (const el of rows) {
      const data = getFiberAddress(el);
      if (!data?.address) continue;
      if (set.has(data.address)) continue;
      const svgs = el.querySelectorAll('svg[class*="remixicon"]');
      for (const svg of svgs) {
        const path = svg.querySelector('path');
        const d = path?.getAttribute('d') || '';
        if (d.startsWith(GHOST_PATH_SIGNATURE)) {
          set.add(data.address);
          break;
        }
      }
    }
    return set;
  }

  // Padre marks fresh-wallet holders (recently funded, no trade history) with a
  // leaf icon. Unique class per icon — no path signature needed.
  function extractVisibleFreshWallets() {
    const set = new Set();
    const rows = Array.from(document.querySelectorAll(ROW_SELECTOR));
    for (const el of rows) {
      const data = getFiberAddress(el);
      if (!data?.address) continue;
      if (set.has(data.address)) continue;
      if (el.querySelector('svg.css-19mx93v')) {
        set.add(data.address);
      }
    }
    return set;
  }

  // Padre marks bundled wallets (part of a coordinated bundle group) with a
  // stacked-diamond icon. Unique class per icon. Note: this is a *presence*
  // check only — Padre may render multiple stacked instances visually, but the
  // bundle group size lives in the clock badge number, not here.
  function extractVisibleBundlers() {
    const set = new Set();
    const rows = Array.from(document.querySelectorAll(ROW_SELECTOR));
    for (const el of rows) {
      const data = getFiberAddress(el);
      if (!data?.address) continue;
      if (set.has(data.address)) continue;
      if (el.querySelector('svg.css-1sd7clg')) {
        set.add(data.address);
      }
    }
    return set;
  }

  function parseSoftwareFromSrc(src) {
    if (!src || !src.startsWith('/assets/')) return null;
    const m = src.match(SW_ASSET_RE);
    return m ? m[1].toLowerCase() : null;
  }

  // Padre's clock badge: an svg.css-o5dho7 followed by an integer in the same
  // parent <span>. The number = how many wallets share this row's funder.
  // Returns the largest integer found in any clock-span on this row, or 0.
  function extractClockNumberFromRow(rowEl) {
    const clockSvgs = rowEl.querySelectorAll('svg.css-o5dho7');
    let max = 0;
    for (const svg of clockSvgs) {
      const span = svg.parentElement;
      if (!span) continue;
      const txt = (span.textContent || '').trim();
      const m = txt.match(/\b(\d{1,4})\b/);
      if (m) {
        const n = parseInt(m[1], 10);
        if (n > max) max = n;
      }
    }
    return max;
  }

  function parseFunderAgeToMinutes(str) {
    if (!str || !FUNDER_AGE_RE.test(str)) return null;
    const match = str.match(/^(\d+(?:\.\d+)?)(s|m|h|d|mo|yr)$/);
    if (!match) return null;
    const n = parseFloat(match[1]);
    const unit = match[2];
    const mult = {
      s: 1 / 60, m: 1, h: 60,
      d: 60 * 24, mo: 60 * 24 * 30, yr: 60 * 24 * 365,
    }[unit];
    return Math.round(n * mult);
  }

  function parseHolderRows() {
    const text = document.body.innerText;
    const headerIdx = text.indexOf('Rank\nAddress\nBalance');
    if (headerIdx === -1) return null;

    let endIdx = text.indexOf('\nInvested\n', headerIdx);
    if (endIdx === -1) endIdx = text.indexOf('\nP1\nP2\nP3\n', headerIdx);
    if (endIdx === -1) endIdx = headerIdx + 8000;

    const lines = text.slice(headerIdx, endIdx).split('\n').map(l => l.trim()).filter(Boolean);

    const isRank = s => /^\d+$/.test(s) && +s > 0 && +s < 500;
    const isAddr = s => /^[A-Za-z0-9]{2,6}[…\.]{1,3}[A-Za-z0-9]{2,6}$/.test(s) || s === 'LIQ POOL';

    const rowStarts = [];
    for (let i = 1; i < lines.length - 1; i++) {
      if (isRank(lines[i]) && isAddr(lines[i + 1])) rowStarts.push(i);
    }

    return rowStarts.map((start, idx) => {
      const nextStart = rowStarts[idx + 1] ?? lines.length;
      const rowLines = lines.slice(start, nextStart);

      let funderAge = null;
      let funderAgeMinutes = null;
      for (let j = rowLines.length - 1; j >= 0; j--) {
        if (FUNDER_AGE_RE.test(rowLines[j])) {
          funderAge = rowLines[j];
          funderAgeMinutes = parseFunderAgeToMinutes(funderAge);
          break;
        }
      }

      return {
        rank: +lines[start],
        isLP: lines[start + 1] === 'LIQ POOL',
        balance: parseFloat(lines[start + 2]?.replace(/,/g, '')) || 0,
        funderAge,
        funderAgeMinutes,
      };
    });
  }

  // ───────────────────────────────────────────────────────────────────
  // Site detection + scrape dispatch
  // ───────────────────────────────────────────────────────────────────

  // Returns which supported site we're on, or null. Used to pick the right
  // scraping engine — Padre and Axiom have completely different DOM structures.
  function detectSite() {
    const h = location.hostname.toLowerCase();
    if (h.includes('trade.padre.gg')) return 'padre';
    if (h.includes('axiom.trade')) return 'axiom';
    return null;
  }

  // Dispatcher: content.js always calls scrapeHolders(); this routes to the
  // correct engine based on the current site.
  async function scrapeHolders() {
    const site = detectSite();
    console.log(`[RugScanner] Detected site: ${site || 'unsupported'}`);
    if (site === 'padre') return scrapePadreHolders();
    if (site === 'axiom') return scrapeAxiomHolders();
    throw new Error('Unsupported site — open a token on trade.padre.gg or axiom.trade.');
  }

  // Axiom engine — not built yet. The Axiom Update will build the holder-tab
  // scraper here once we've mapped Axiom's DOM structure.
  async function scrapeAxiomHolders() {
    throw new Error('Axiom support is coming soon — holder scraping for axiom.trade is not built yet.');
  }

  // ───────────────────────────────────────────────────────────────────
  // Padre engine — orchestrates scrolling and merges all extractors
  // ───────────────────────────────────────────────────────────────────

  async function scrapePadreHolders() {
    await ensureHoldersTab();
    await sleep(800);

    const container = findScrollContainer();
    if (!container) throw new Error('Holder list scroll container not found');
    console.log(`[RugScanner] Scroll container: clientHeight=${container.clientHeight}, scrollHeight=${container.scrollHeight}`);

    container.scrollTop = 0;
    await sleep(500);

    const addressMap = {};
    const softwareMap = {};
    const clockMap = {};
    const insiderSet = new Set();
    const freshWalletSet = new Set();
    const bundlerSet = new Set();
    const stepSize = Math.floor(container.clientHeight * 0.55);
    let pos = 0, passes = 0;
    const rowMap = {}; // accumulated text-parsed rows keyed by rank

    const captureRows = () => {
      const partial = parseHolderRows();
      if (!partial) return;
      for (const r of partial) {
        // Don't overwrite once we have a row — first sighting wins.
        // (rank is stable per holder, balance/funderAge can re-render slightly during scroll.)
        if (!rowMap[r.rank]) rowMap[r.rank] = r;
      }
    };

    console.log('[RugScanner] Scanning holders...');

    while (passes < 60) {
      Object.assign(addressMap, extractVisibleAddresses());
      Object.assign(softwareMap, extractVisibleSoftware());
      Object.assign(clockMap, extractVisibleClocks());
      for (const a of extractVisibleInsiders()) insiderSet.add(a);
      for (const a of extractVisibleFreshWallets()) freshWalletSet.add(a);
      for (const a of extractVisibleBundlers()) bundlerSet.add(a);
      captureRows();
      const atBottom = pos >= container.scrollHeight - container.clientHeight - 5;
      if (atBottom) break;
      pos = Math.min(pos + stepSize, container.scrollHeight);
      container.scrollTop = pos;
      await sleep(200);
      passes++;
    }
    Object.assign(addressMap, extractVisibleAddresses());
    Object.assign(softwareMap, extractVisibleSoftware());
    Object.assign(clockMap, extractVisibleClocks());
    for (const a of extractVisibleInsiders()) insiderSet.add(a);
    for (const a of extractVisibleFreshWallets()) freshWalletSet.add(a);
    for (const a of extractVisibleBundlers()) bundlerSet.add(a);
    captureRows();

    container.scrollTop = 0;
    await sleep(500);

    const rows = Object.values(rowMap).sort((a, b) => a.rank - b.rank);
    if (rows.length === 0) {
      throw new Error('Could not parse holder rows — is the Holders tab visible?');
    }

    const lpRow = rows.find(r => r.isLP);
    const lpRank = lpRow?.rank ?? null;
    console.log(`[RugScanner] Rows: ${rows.length} | Addresses: ${Object.keys(addressMap).length} | LP rank: ${lpRank ?? 'none'}`);

    // --- Rank-1 LP check ---
    const rank1 = rows.find(r => r.rank === 1);
    const rank1IsLP = rank1?.isLP === true;
    const flags = [];
    if (rank1 && !rank1IsLP) {
      const totalBalanceForPct = rows.reduce((s, r) => s + r.balance, 0);
      const rank1Pct = totalBalanceForPct > 0
        ? Math.round(rank1.balance / totalBalanceForPct * 10000) / 100
        : 0;
      flags.push({
        severity: 'CRITICAL',
        code: 'NON_LP_TOP_HOLDER',
        message: `Rank 1 is a wallet holding ${rank1Pct}% — more than the liquidity pool`,
        points: 75,
        noBuy: true,
      });
      console.warn('[RugScanner] CRITICAL: rank 1 is not the LP', { rank1Pct });
    }

    const totalBalance = rows.reduce((s, r) => s + r.balance, 0);
    const holders = [];

    for (const row of rows) {
      if (row.isLP) continue;
      const address = addressMap[row.rank] || `unknown_rank_${row.rank}`;
      holders.push({
        rank: row.rank,
        address,
        percentage: totalBalance > 0 ? Math.round(row.balance / totalBalance * 10000) / 100 : 0,
        balance: row.balance,
        isLP: false,
        funder: null,
        funderAge: row.funderAge,
        funderAgeMinutes: row.funderAgeMinutes,
        software: softwareMap[address] || null,
        clockNumber: clockMap[address] || 0,
        isInsider: insiderSet.has(address),
        isFreshWallet: freshWalletSet.has(address),
        isBundled: bundlerSet.has(address),
      });
    }

    holders.sort((a, b) => a.rank - b.rank);
    holders.forEach((h, i) => { h.rank = i + 1; });

    const withSoftware = holders.filter(h => h.software).length;
    console.log(`[RugScanner] Software detected: ${withSoftware}/${holders.length}`);

    const axiomCount = holders.filter(h => h.software === 'axiom').length;
    console.log(`[RugScanner] Axiom detected: ${axiomCount}/${holders.length}`);

    const terminalCount = holders.filter(h => h.software === 'terminal').length;
    console.log(`[RugScanner] Terminal detected: ${terminalCount}/${holders.length}`);

    const clockedHolders = holders.filter(h => h.clockNumber > 0);
    const clockIconCount = clockedHolders.length;
    const maxClockNumber = clockedHolders.reduce((m, h) => Math.max(m, h.clockNumber), 0);
    console.log(`[RugScanner] Clock badges: ${clockIconCount}/${holders.length} | largest group: ${maxClockNumber}`);

    const insiderCount = holders.filter(h => h.isInsider).length;
    console.log(`[RugScanner] Insiders detected: ${insiderCount}/${holders.length}`);

    const freshWalletCount = holders.filter(h => h.isFreshWallet).length;
    console.log(`[RugScanner] Fresh wallets detected: ${freshWalletCount}/${holders.length}`);

    const bundlerCount = holders.filter(h => h.isBundled).length;
    console.log(`[RugScanner] Bundlers detected: ${bundlerCount}/${holders.length}`);

    const withAge = holders.filter(h => h.funderAgeMinutes != null).length;
    console.log(`[RugScanner] Funder ages parsed: ${withAge}/${holders.length}`);

    return { holders, holderCount: rows.length, flags, lpRank, clockIconCount, maxClockNumber, insiderCount, freshWalletCount, bundlerCount, axiomCount, terminalCount };
  }

  // ───────────────────────────────────────────────────────────────────
  // Event protocol — listens for requests from content.js (isolated world)
  // ───────────────────────────────────────────────────────────────────

  window.addEventListener('rs-scrape-request', async (e) => {
    const { requestId } = e.detail || {};
    if (!requestId) return;
    try {
      const result = await scrapeHolders();
      window.dispatchEvent(new CustomEvent('rs-scrape-response', {
        detail: { requestId, success: true, result }
      }));
    } catch (err) {
      window.dispatchEvent(new CustomEvent('rs-scrape-response', {
        detail: { requestId, success: false, error: err.message }
      }));
    }
  });

  console.log('[RugScanner] Page-world scraper v1 loaded');
})();
