// RugScanner Pro — Content Script v7
// Runs in ISOLATED world. Owns: chrome.runtime messaging, auth tokens, backend calls.
// Does NOT touch the DOM directly — all scraping happens in scraper.js (MAIN world).
// Communicates with scraper.js via 'rs-scrape-request' / 'rs-scrape-response' events.

const BACKEND_URL = 'https://rugscanner-production-1a92.up.railway.app';

// Which supported site we're on. Keep in sync with detectSite() in
// scraper.js and sidebar.js.
function detectSite() {
  const h = location.hostname.toLowerCase();
  if (h.includes('trade.padre.gg')) return 'padre';
  if (h.includes('axiom.trade')) return 'axiom';
  return null;
}

function getTokenCA() {
  const match = window.location.pathname.match(/\/([1-9A-HJ-NP-Za-km-z]{32,44})(?:\/|$)/);
  return match ? match[1] : null;
}

// ───────────────────────────────────────────────────────────────────
// Bridge to page-world scraper (scraper.js)
// ───────────────────────────────────────────────────────────────────

function callScraper(timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const requestId = `rs-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    const handler = (e) => {
      if (e.detail?.requestId !== requestId) return;
      window.removeEventListener('rs-scrape-response', handler);
      clearTimeout(timer);
      if (e.detail.success) resolve(e.detail.result);
      else reject(new Error(e.detail.error || 'Scrape failed'));
    };

    const timer = setTimeout(() => {
      window.removeEventListener('rs-scrape-response', handler);
      reject(new Error('Scraper timeout — page-world script may not be loaded. Reload Padre and try again.'));
    }, timeoutMs);

    window.addEventListener('rs-scrape-response', handler);
    window.dispatchEvent(new CustomEvent('rs-scrape-request', { detail: { requestId } }));
  });
}

// ───────────────────────────────────────────────────────────────────
// Scan flow — calls scraper, then ships results to backend for analysis
// ───────────────────────────────────────────────────────────────────

async function runScan(authToken, mode, overrideCA) {
  const site = detectSite();
  const ca = overrideCA || getTokenCA();
  if (!ca) throw new Error('Could not detect token CA — are you on a token page?');
  console.log('[RugScanner] CA:', ca, '| mode:', mode, '| site:', site);

  const scrape = await callScraper();
  const { holders, holderCount, flags, lpRank, clockIconCount, maxClockNumber, insiderCount, freshWalletCount, bundlerCount, axiomCount, terminalCount } = scrape;
  if (!holders || holders.length === 0) throw new Error('No holders found');

  const response = await fetch(`${BACKEND_URL}/analyze-scraped`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${authToken}`
    },
    body: JSON.stringify({
      ca,
      lpRank,
      mode,
      holderCount,
      holders,
      scraperFlags: flags,
      clockIconCount,
      maxClockNumber,
      insiderCount,
      freshWalletCount,
      bundlerCount,
      axiomCount,
      terminalCount,
      site,
      source: `${site || 'unknown'}_scrape_v7`,
    }),
  });

  if (!response.ok) throw new Error(`Backend error ${response.status}: ${await response.text()}`);
  return await response.json();
}

// ───────────────────────────────────────────────────────────────────
// Message listener — entry point from sidebar.js
// ───────────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'PING') { sendResponse({ pong: true }); return; }
  if (message.type === 'SCAN_TOKEN') {
    runScan(message.authToken, message.mode, message.ca)
      .then(result => sendResponse({ success: true, result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
  if (message.type === 'GET_CA') sendResponse({ ca: getTokenCA() });
});

console.log('[RugScanner] Content script v7 loaded (isolated world bridge)');
