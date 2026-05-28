// RugScanner Pro - Sidebar JS v18
 
const API = 'https://rugscanner-production-1a92.up.railway.app';
 
let scanning = false;
let authMode = 'login';
let currentResult = null;
 
const loginScreen = document.getElementById('loginScreen');
const appScreen   = document.getElementById('appScreen');
const headerRight = document.getElementById('headerRight');
const headerEmail = document.getElementById('headerEmail');
const btnQuick    = document.getElementById('btnQuick');
const statusEl    = document.getElementById('status');
const resultsEl   = document.getElementById('results');
const caInput     = document.getElementById('caInput');
const caError     = document.getElementById('caError');

// Solana addresses are base58, 32-44 chars
const CA_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function readCA() {
  const raw = (caInput?.value || '').trim();
  if (!raw) return { ok: false, error: 'Paste a contract address first.' };
  if (!CA_REGEX.test(raw)) return { ok: false, error: 'That doesn\'t look like a valid Solana CA.' };
  return { ok: true, ca: raw };
}
 
const getStorage = key => new Promise(res => chrome.storage.local.get(key, d => res(d[key] || null)));
const setStorage = obj => new Promise(res => chrome.storage.local.set(obj, res));
const clearStorage = () => new Promise(res => chrome.storage.local.remove(['rsp_token','rsp_email','rsp_pro'], res));
 
async function init() {
  const token = await getStorage('rsp_token');
  if (!token) return showLogin();
  try {
    const res = await fetch(API + '/auth/me', { headers: { 'Authorization': 'Bearer ' + token } });
    if (!res.ok) { await clearStorage(); return showLogin(); }
    const data = await res.json();
    showApp(data.email, data.isPro);
  } catch { showLogin(); }
}
 
function showLogin() {
  loginScreen.style.display = 'flex';
  appScreen.style.display = 'none';
  headerRight.style.display = 'none';
}
 
function showApp(email, isPro) {
  loginScreen.style.display = 'none';
  appScreen.style.display = 'block';
  headerRight.style.display = 'flex';
  headerEmail.textContent = email;
  setStorage({ rsp_email: email, rsp_pro: isPro });
}
 
function toggleAuthMode() {
  authMode = authMode === 'login' ? 'signup' : 'login';
  document.getElementById('authTitle').textContent = authMode === 'login' ? 'Welcome back' : 'Create account';
  document.getElementById('authSubtitle').textContent = authMode === 'login' ? 'Log in to use RugScanner Pro' : 'Sign up free — no credit card required';
  document.getElementById('authBtn').textContent = authMode === 'login' ? 'Log in' : 'Create account';
  document.getElementById('authSwitch').innerHTML = authMode === 'login'
    ? "Don't have an account? <a id='authSwitchLink'>Sign up free</a>"
    : "Already have an account? <a id='authSwitchLink'>Log in</a>";
  document.getElementById('authSwitchLink').addEventListener('click', toggleAuthMode);
  document.getElementById('authError').textContent = '';
}
 
async function submitAuth() {
  const email    = document.getElementById('authEmail').value.trim();
  const password = document.getElementById('authPassword').value;
  const errEl    = document.getElementById('authError');
  const btn      = document.getElementById('authBtn');
  if (!email || !password) { errEl.textContent = 'Please fill in all fields.'; return; }
  btn.textContent = 'Please wait...';
  btn.disabled = true;
  errEl.textContent = '';
  try {
    const res = await fetch(API + (authMode === 'login' ? '/auth/login' : '/auth/signup'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();
    if (!res.ok) { errEl.textContent = data.error || 'Something went wrong.'; return; }
    await setStorage({ rsp_token: data.token, rsp_email: data.email, rsp_pro: data.isPro });
    showApp(data.email, data.isPro);
  } catch { errEl.textContent = 'Network error. Please try again.'; }
  finally {
    btn.disabled = false;
    btn.textContent = authMode === 'login' ? 'Log in' : 'Create account';
  }
}
 
async function signOut() {
  await clearStorage();
  currentResult = null;
  resultsEl.innerHTML = emptyState();
  showLogin();
}
 
// Returns which supported site a URL belongs to, or null.
// Keep this in sync with detectSite() in scraper.js and content.js.
function detectSite(url) {
  const u = (url || '').toLowerCase();
  if (u.includes('trade.padre.gg')) return 'padre';
  if (u.includes('axiom.trade')) return 'axiom';
  return null;
}

// Send message to content.js on the active supported tab.
// CA is now provided by the user via the input box, so we skip URL/fiber detection
// and resolve-mint entirely — that whole pipeline is what was returning wrong addresses.
function sendToContentScript(message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab) return reject(new Error('No active tab'));
      const site = detectSite(tab.url);
      if (!site) {
        return reject(new Error('Go to trade.padre.gg or axiom.trade first'));
      }

      // Ping content script, inject if needed, then send scan
      chrome.tabs.sendMessage(tab.id, { type: 'PING' }, (pingRes) => {
        if (chrome.runtime.lastError || !pingRes?.pong) {
          chrome.scripting.executeScript(
            { target: { tabId: tab.id }, files: ['content.js'] },
            () => {
              if (chrome.runtime.lastError) {
                return reject(new Error('Could not inject scanner — reload padre.gg and try again'));
              }
              setTimeout(() => {
                chrome.tabs.sendMessage(tab.id, message, (response) => {
                  if (chrome.runtime.lastError) return reject(new Error('Scanner not responding after inject'));
                  resolve(response);
                });
              }, 600);
            }
          );
        } else {
          chrome.tabs.sendMessage(tab.id, message, (response) => {
            if (chrome.runtime.lastError) return reject(new Error('Scanner stopped responding'));
            resolve(response);
          });
        }
      });
    });
  });
}
 
function setScanning(val) {
  scanning = val;
  btnQuick.disabled = val;
}
 
function setStatus(msg, type = '') {
  statusEl.textContent = msg;
  statusEl.className = type;
}
 
async function startScan(mode) {
  if (scanning) return;

  // Validate CA before doing anything else
  const parsed = readCA();
  if (!parsed.ok) {
    if (caError) caError.textContent = parsed.error;
    caInput?.focus();
    return;
  }
  if (caError) caError.textContent = '';

  setScanning(true);
  setStatus('Reading holders from page...', 'scanning');
  resultsEl.innerHTML = '';

  try {
    const token = await getStorage('rsp_token');
    if (!token) { showLogin(); return; }

    const response = await sendToContentScript({
      type: 'SCAN_TOKEN',
      authToken: token,
      mode,
      ca: parsed.ca,
    });
 
    if (!response?.success) {
      if (response?.error?.includes('PRO')) {
        setStatus('');
        setScanning(false);
        resultsEl.innerHTML = upgradePrompt();
        document.getElementById('btnUpgrade')?.addEventListener('click', openUpgrade);
        return;
      }
      setStatus(response?.error || 'Scan failed.', 'error');
      return;
    }
 
    setStatus('✓ Scan complete');
    currentResult = response.result;
    renderResult(response.result);
 
  } catch (err) {
    setStatus(err.message || 'Scan failed.', 'error');
  } finally {
    setScanning(false);
  }
}
 
async function openUpgrade() {
  const token = await getStorage('rsp_token');
  if (!token) { showLogin(); return; }
  try {
    const res = await fetch(API + '/billing/checkout', { method: 'POST', headers: { 'Authorization': 'Bearer ' + token } });
    const data = await res.json();
    if (data.url) chrome.tabs.create({ url: data.url });
  } catch { chrome.tabs.create({ url: API }); }
}
 
function emptyState() {
  return `<div class="empty-state">
    <div class="icon">🛡️</div>
    <h2>Ready to scan</h2>
    <p>Open a token on trade.padre.gg with the Holders tab visible, then hit Scan.</p>
  </div>`;
}
 
function upgradePrompt() {
  return `<div class="upgrade-prompt">
    <p>AI Scan requires a PRO subscription.</p>
    <button class="btn-upgrade" id="btnUpgrade">Upgrade to PRO — $20/mo</button>
  </div>`;
}
 
function getVerdictText(bars) {
  return ['LOW RISK','MILD RISK','MEDIUM RISK','HIGH RISK','DO NOT BUY'][bars - 1];
}
 
async function renderResult(result) {
  const score       = result.score ?? 0;
  const bars        = result.bars ?? 1;
  const flags       = result.flags || [];
  const noBuy       = result.noBuy || result.instantNoBuy || [];
  const holderCount = result.holderCount;
  const stats       = result.stats || {};
  const verdict     = result.verdict || result.aiAnalysis || null;
  const deathTrap      = result.deathTrap || false;
  const dominantFunder = result.dominantFunder || null;
 
  const barsHtml = [1,2,3,4,5].map(i =>
    `<div class="bar ${i <= bars ? `active-${bars}` : ''}"></div>`
  ).join('');
 
  const noBuyHtml = noBuy.length > 0 ? `
    <div class="no-buy-alert visible">
      <h3>⛔ DO NOT BUY — INSTANT SIGNALS</h3>
      <ul>${noBuy.map(r => `<li>${r}</li>`).join('')}</ul>
    </div>` : '';
 
  const scoreClass = bars >= 4 ? 'danger' : bars >= 3 ? 'warn' : 'good';
 
  const flagsHtml = !flags.length
    ? '<p style="color:var(--muted);font-size:11px;font-family:Space Mono,monospace;">No flags detected — looks clean.</p>'
    : flags.map((f, i) => `
        <div class="flag-item ${f.severity}" data-index="${i}">
          <span class="flag-sev">${f.severity}</span>
          <div class="flag-text">${f.text}</div>
          ${f.detail ? `<div class="flag-detail">${f.detail}</div>` : ''}
        </div>`).join('');
 
  const isPro = await getStorage('rsp_pro');
 
  // Verdict display disabled during debugging — re-enable when rule engine is dialed in
  let aiHtml = '';
 
  resultsEl.innerHTML = `
    <div class="risk-meter">
      <div class="risk-header">
        <div>
          <div class="risk-label">RUG RISK</div>
          <div class="risk-verdict verdict-${bars}">${getVerdictText(bars)}</div>
        </div>
        <div class="risk-score ${scoreClass}">${score}<span>/100</span></div>
      </div>
      <div class="bars-container">${barsHtml}</div>
      <div class="bar-labels"><span>LOW</span><span>MILD</span><span>MED</span><span>HIGH</span><span>EXTREME</span></div>
    </div>
    ${noBuyHtml}
    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-label">Top Holder</div>
        <div class="stat-value ${(stats.topHolderPct||0) >= 8 ? 'danger' : (stats.topHolderPct||0) >= 4 ? 'warn' : 'good'}">
          ${stats.topHolderPct != null ? stats.topHolderPct.toFixed(1)+'%' : 'n/a'}
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Funder Clusters</div>
        <div class="stat-value ${(stats.funderClusters||0) >= 3 ? 'danger' : (stats.funderClusters||0) >= 1 ? 'warn' : 'good'}">
          ${stats.funderClusters ?? 0}
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Total Holders</div>
      <div class="stat-value">${holderCount != null ? (holderCount >= 5000 ? '5000+' : holderCount.toLocaleString()) : 'n/a'}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Coordinated</div>
        <div class="stat-value ${(dominantFunder?.realCount||0) >= 10 ? 'danger' : (dominantFunder?.realCount||0) >= 5 ? 'warn' : 'good'}">
          ${dominantFunder?.ratio !== undefined ? (dominantFunder.ratio*100).toFixed(0)+'%' : dominantFunder?.count ? dominantFunder.count + ' wallets' : 'None'}
        </div>
      </div>
    </div>
    ${dominantFunder && dominantFunder.pct >= 20 ? `
    <div class="funder-alert ${dominantFunder.pct >= 40 ? 'critical' : 'warn'}">
      <span class="funder-icon">⚠</span>
      <div>
        <div class="funder-name">${dominantFunder.funder}</div>
        <div class="funder-detail">funded ${dominantFunder.count} wallets${dominantFunder.maxClusterCount ? ' · ' + dominantFunder.maxClusterCount + ' coordinated' : ''}</div>
      </div>
    </div>` : ''}
    <div class="divider"></div>
    <div class="flags-section">
      <h2>Flags (${flags.length})</h2>
      <div class="flag-list">${flagsHtml}</div>
    </div>
    ${aiHtml}
  `;
 
  document.querySelectorAll('.flag-item').forEach(el => el.addEventListener('click', () => el.classList.toggle('expanded')));
  document.getElementById('btnUpgrade')?.addEventListener('click', openUpgrade);
}
 
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('authBtn').addEventListener('click', submitAuth);
  document.getElementById('authPassword').addEventListener('keydown', e => { if (e.key === 'Enter') submitAuth(); });
  document.getElementById('authSwitchLink').addEventListener('click', toggleAuthMode);
  document.getElementById('btnSignOut').addEventListener('click', signOut);
  btnQuick.addEventListener('click', () => startScan('quick'));

  if (caInput) {
    caInput.addEventListener('input', () => { if (caError) caError.textContent = ''; });
    caInput.addEventListener('keydown', e => { if (e.key === 'Enter') startScan('quick'); });
  }
});
 
init();