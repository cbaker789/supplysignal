import { parseCSV, normalizeOrder, previewImport, IMPORT_COLUMNS, receiptSummary, workMatches } from '/core.js';
const $ = (s, root = document) => root.querySelector(s);
const e = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const money = (n, c = 'USD', compact = false) => { try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: c, maximumFractionDigits: compact ? 0 : 2 }).format(n); } catch { return `${c} ${Number(n).toFixed(2)}`; } };
const num = n => Number(n).toLocaleString('en-US');
const fmtDate = s => s ? new Date(s + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : 'Not provided';
const fullDate = s => new Date(s).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const statusLabel = s => ({ open: 'Open', in_review: 'In review', waiting_supplier: 'Waiting on supplier', escalated: 'Escalated', resolved: 'Resolved' }[s] || s);
const suppliers = () => [...new Set(app.orders.map(o => o.supplier))].sort();
const supplierColor = name => ['','amber','violet','teal'][Math.max(0, suppliers().indexOf(name)) % 4];
const initials = name => name.split(' ').map(w => w[0]).slice(0,2).join('').toUpperCase();
const avatar = name => `<span class="supplier-avatar ${supplierColor(name)}">${e(initials(name))}</span>`;
let app = null, page = 'overview', filter = 'all', query = '', supplier = '', pageIndex = 0, activeOrder = '', busy = false, importCSV = '', chosenFile = null, selectedDocument = null, extracted = null, priorFocus = null;
const PAGE_SIZE = 12;
const pages = { work: ['My work today','check'], receiving: ['Receiving','box'], overview: ['Overview','grid'], assistant: ['AI assistant','spark'], exceptions: ['Exceptions','alert'], orders: ['Purchase orders','box'], documents: ['Documents','file'], suppliers: ['Suppliers','building'], audit: ['Audit log','clock'] };
let authMode = '', resetToken = '', authBusy = false;
const accountChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('supplysignal-accounts') : null;
if (accountChannel) accountChannel.onmessage = () => { if (authMode === 'local') location.reload(); };
window.addEventListener('pageshow', event => { if (event.persisted && authMode === 'local') location.reload(); });
async function api(path, options = {}) {
  const { method = 'GET', body, form } = options;
  const response = await fetch(path, { method, credentials: 'same-origin', headers: { ...(app?.workspace?.id && path !== '/api/bootstrap' && !path.startsWith('/api/auth/') ? { 'x-supplysignal-workspace': app.workspace.id } : {}), ...(method !== 'GET' ? { 'x-supplysignal': '1' } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : form ? { body: form } : {}) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && authMode === 'local' && !path.startsWith('/api/auth/')) showAuth('sign-in', 'Your session expired. Please sign in again.');
    throw new Error(data.error || 'The request could not be completed.');
  }
  return data;
}
async function boot() {
  try {
    const session = await api('/api/auth/session');
    authMode = session.mode;
    phoneStatus = { phone:session.phone, delivery:session.delivery };
    if (authMode === 'local') {
      if (location.hash.startsWith('#reset-password=')) {
        resetToken = location.hash.slice('#reset-password='.length);
        history.replaceState(null, '', '#reset-password');
        showAuth('reset-password'); return;
      }
      if (!session.user) {
        showAuth(['create-account', 'forgot-password', 'reset-password'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'sign-in'); return;
      }
    }
    app = await api('/api/bootstrap');
    if (app.capabilities.team) app.team = await api('/api/team');
    loadPreferences();
    document.body.classList.remove('auth-screen'); $('#auth-root').hidden = true; $('#auth-root').replaceChildren();
    updateProfile();
    $('#storage-label').textContent = app.capabilities.offline ? 'Browser demo · saved on this device' : app.capabilities.hosted ? 'Saved to your private workspace' : 'Saved locally · SQLite workspace';
    $('#profile-mode').textContent = app.capabilities.offline ? 'Browser demo workspace' : app.capabilities.hosted ? 'Private workspace' : 'Local workspace';
    render();
  } catch (error) {
    if (document.body.classList.contains('auth-screen')) { formError(error.message); return; }
    $('#main').innerHTML = `<div class="card empty-state"><div class="empty-icon">${icon('alert')}</div><h1>Workspace unavailable</h1><p>${e(error.message)}</p><button class="btn btn-primary" data-action="reload">Try again</button>${authMode === 'hosted' ? '<p class="muted-note">If you need to sign in, <a href="/signin-with-chatgpt?return_to=%2F" target="_top">open your private workspace</a>.</p>' : ''}</div>`;
  }
}
function updateProfile() {
  const name = app.user.name || (app.capabilities.offline ? 'Browser demo' : app.user.email);
  $('#profile-name').textContent = name;
  $('#workspace-name').textContent = app.team?.workspaces.find(w => w.id === app.workspace.id)?.name || (app.capabilities.offline ? 'Demo workspace' : `${name.split(' ')[0]}'s workspace`);
  document.querySelectorAll('[data-user-initials]').forEach(el => { el.textContent = initials(name); });
  $('#account-button').hidden = !app.capabilities.accounts;
  $('#team-button').hidden = !app.capabilities.team;
  $('#signout-button').hidden = !app.capabilities.accounts;
}
function authInput(label, name, type, autocomplete, extra = '') {
  return `<div class="field"><label for="auth-${name}">${label}</label><input id="auth-${name}" name="${name}" type="${type}" autocomplete="${autocomplete}" required ${extra}></div>`;
}
function passwordInput(label = 'Password', name = 'password', current = false) {
  return authInput(label, name, 'password', current ? 'current-password' : 'new-password', `${current ? '' : 'minlength="12"'} maxlength="128"`);
}
function showAuth(view = 'sign-in', message = '') {
  clearChat(); app = null; selectedDocument = null; extracted = null; importCSV = ''; chosenFile = null;
  closeOverlay(); $('#main').replaceChildren(); $('#nav').replaceChildren();
  document.body.classList.add('auth-screen'); $('#auth-root').hidden = false;
  const titles = { 'sign-in': ['Welcome back', 'Sign in to your purchasing workspace.'], 'create-account': ['Create your account', 'Keep supplier commitments in one private workspace.'], 'forgot-password': ['Forgot your password?', 'Enter your email and we’ll prepare a reset link.'], 'reset-password': ['Choose a new password', 'Use a unique password with at least 12 characters.'] };
  if (!titles[view]) view = 'sign-in';
  const [title, description] = titles[view];
  let fields = '';
  if (view === 'create-account') fields += authInput('Full name', 'name', 'text', 'name', 'maxlength="80"');
  if (view !== 'reset-password') fields += authInput('Email address', 'email', 'email', view === 'sign-in' ? 'username' : 'email', 'maxlength="254"');
  if (view !== 'forgot-password') fields += passwordInput('Password', 'password', view === 'sign-in');
  if (['create-account', 'reset-password'].includes(view)) fields += '<p class="muted-note password-hint">12–128 characters. Spaces and passphrases are welcome.</p>' + passwordInput('Confirm password', 'confirm');
  const submitLabel = { 'sign-in': 'Sign in', 'create-account': 'Create account', 'forgot-password': 'Prepare reset email', 'reset-password': 'Reset password' }[view];
  const missingToken = view === 'reset-password' && !resetToken;
  $('#auth-root').innerHTML = `<div class="auth-layout"><section class="auth-story"><a class="brand" href="#sign-in" data-auth-view="sign-in"><span class="brand-mark">${icon('trend')}</span><span>Supply<span class="brand-light">Signal</span><small>PROCUREMENT INTELLIGENCE</small></span></a><div><div class="eyebrow">CLARITY IN EVERY COMMITMENT</div><h1>Better purchasing<br>starts with a<br>clearer signal.</h1><p>Keep orders, supplier confirmations, and the next steps together.</p><div class="auth-benefit">${icon('check')} Your own purchasing workspace</div><div class="auth-benefit">${icon('check')} A record of every decision</div></div><small>SupplySignal · Local desktop workspace</small></section><section class="auth-form-panel" aria-labelledby="auth-title"><div class="auth-form-inner"><div class="eyebrow">YOUR WORKSPACE</div><h2 id="auth-title" tabindex="-1">${title}</h2><p class="subtitle">${description}</p>${message ? `<div class="auth-message" role="status">${e(message)}</div>` : ''}<div id="form-error" aria-live="polite"></div>${missingToken ? '<p class="error-message">Open the complete link in your reset email, or request a new one.</p><a href="#forgot-password" data-auth-view="forgot-password">Request a new reset link</a>' : `<form id="auth-form" data-view="${view}">${fields}${view === 'sign-in' ? '<div class="auth-forgot"><a href="#forgot-password" data-auth-view="forgot-password">Forgot password?</a></div>' : ''}<button class="btn btn-primary auth-submit" type="submit" data-submit>${submitLabel}</button></form>`}${view === 'sign-in' ? '<p class="auth-switch">New to SupplySignal? <a href="#create-account" data-auth-view="create-account">Create an account</a></p>' : '<p class="auth-switch"><a href="#sign-in" data-auth-view="sign-in">Back to sign in</a></p>'}${view === 'forgot-password' ? '<div class="auth-demo-note"><strong>Demo email delivery</strong><p>No email is sent. Reset emails are saved in this project’s <code>.local/mail</code> folder. In Finder, press ⌘⇧. to show hidden folders, then open the newest HTML file.</p></div>' : '<p class="auth-footnote">Accounts and workspaces are stored on this Mac.</p>'}</div></section></div>`;
  requestAnimationFrame(() => $('#auth-title')?.focus());
}
let phoneStatus = {};
function phoneSettings() {
  const enabled = Boolean(phoneStatus.phone);
  const status = enabled ? 'On · ' + e(phoneStatus.phone) : 'Off';
  return `<div class="divider">TWO-FACTOR AUTHENTICATION</div>
    <p>SMS verification · <strong>${status}</strong></p>
    ${phoneStatus.delivery ? `<button class="btn" data-action="phone-settings" type="button">${enabled ? 'Disable' : 'Enable'} phone verification</button>`
      : '<p class="muted-note">Twilio Verify is unavailable. Configure the SMS service and restart SupplySignal.</p>'}`;
}
function openPhoneSettings() {
  const enabled = Boolean(phoneStatus.phone);
  modal(enabled ? 'Disable phone verification' : 'Enable phone verification',
    enabled ? 'Confirm with a code sent to ' + e(phoneStatus.phone) + '.' : 'Verify a mobile number to require an SMS code at each sign-in.',
    `<form id="phone-form" data-action-name="${enabled?'phone-disable':'phone-enable'}">
      ${enabled ? '' : authInput('Mobile number with country code','phone','tel','tel','placeholder="+1 202 555 0123" maxlength="25"')}
      ${passwordInput('Current password','password',true)}
      <p class="muted-note">Twilio will send a text message. Message and data rates may apply.</p>
      <button class="btn btn-primary" data-submit>Send verification code</button></form>`,
    '<button class="btn" data-action="close">Cancel</button>');
}
function showPhoneCode(result) {
  const login = result.purpose === 'login';
  const label = login ? 'Verify and sign in' : result.purpose === 'enable' ? 'Verify and enable' : 'Verify and disable';
  const form = `<form id="phone-form" data-action-name="phone-verify">
    ${authInput('Six-digit code','code','text','one-time-code','inputmode="numeric" pattern="[0-9]{6}" minlength="6" maxlength="6"')}
    <p class="muted-note">Expires in five minutes. If the code doesn’t arrive, start over to request another text.</p>
    <button class="btn btn-primary auth-submit" data-submit>${label}</button></form>`;
  const description = 'Enter the code sent to ' + e(result.phone) + '.';
  if (login) {
    $('.auth-form-inner').innerHTML = `<div class="eyebrow">TWO-FACTOR AUTHENTICATION</div><h2>Check your phone</h2>
      <p class="subtitle">${description}</p><div id="form-error"></div>${form}
      <p class="auth-switch"><a href="#sign-in" data-auth-view="sign-in">Back to sign in</a></p>`;
  } else {
    modal('Check your phone',description,form,'<button class="btn" data-action="close">Cancel</button>');
  }
  $('#phone-form').dataset.challenge = result.challenge;
  $('#auth-code').focus();
}

function openAccount() {
  modal('My account', 'Manage your profile and sign-in details.', `<form id="account-profile-form">${authInput('Full name', 'name', 'text', 'name', 'maxlength="80"')}<p class="muted-note">Email: <strong>${e(app.user.email)}</strong></p><button class="btn btn-primary" data-submit type="submit">Save profile</button></form>${phoneSettings()}<div class="divider">CHANGE PASSWORD</div><form id="account-password-form"><input type="hidden" name="username" autocomplete="username" value="${e(app.user.email)}">${passwordInput('Current password', 'currentPassword', true)}${passwordInput('New password')}${passwordInput('Confirm new password', 'confirm')}<p class="muted-note">Changing your password signs you out on every browser. Use 12–128 characters.</p><button class="btn" data-submit type="submit">Change password</button></form>`, '<button class="btn" data-action="close">Close</button>');
  $('#auth-name').value = app.user.name;
}
document.addEventListener('submit', async event => {
  const form = event.target;
  if (!form.matches('#phone-form,#auth-form,#account-profile-form,#account-password-form')) return;
  event.preventDefault();
  if (authBusy || !form.reportValidity()) return;
  const data = Object.fromEntries(new FormData(form));
  if ('confirm' in data && data.password !== data.confirm) { formError('The passwords do not match.'); return; }
  delete data.confirm;
  const view = form.dataset.view;
  if (form.dataset.challenge) data.challenge = form.dataset.challenge;
  const action = form.id === 'phone-form' ? form.dataset.actionName : form.id === 'account-profile-form' ? 'profile' : form.id === 'account-password-form' ? 'password' : ({ 'sign-in': 'login', 'create-account': 'register', 'forgot-password': 'forgot-password', 'reset-password': 'reset-password' })[view];
  if (action === 'reset-password') data.token = resetToken;
  authBusy = true; setBusy(true);
  const feedback = $('#form-error'); if (feedback) feedback.replaceChildren();
  try {
    const result = await api('/api/auth/' + action, { method: 'POST', body: data });
    if (result.challenge) {
      if (form.isConnected) showPhoneCode(result);
    } else if (action === 'phone-verify' && app) {
      closeOverlay(); await boot(); accountChannel?.postMessage('profile');
      toast(phoneStatus.phone ? 'Phone verification enabled.' : 'Phone verification disabled.');
    } else if (action === 'forgot-password') {
      showAuth('forgot-password', result.message);
    } else if (action === 'profile') {
      app.user = result.user; updateProfile(); closeOverlay(); toast('Profile updated.'); accountChannel?.postMessage('profile');
    } else if (['password', 'reset-password'].includes(action)) {
      resetToken = ''; history.replaceState(null, '', '#sign-in'); showAuth('sign-in', 'Your password has been updated. Sign in with your new password.'); accountChannel?.postMessage('signed-out');
    } else {
      history.replaceState(null, '', '#work'); page = 'work'; await boot(); accountChannel?.postMessage('signed-in');
    }
  } catch (error) { formError(error.message); }
  finally { authBusy = false; setBusy(false); }
});
async function command(name, payload = {}) {
  if (busy) return false; busy = true; setBusy(true);
  const workspace = app;
  try {
    const result = await api('/api/command', { method: 'POST', body: { revision: app.revision, command: name, payload } });
    if (app !== workspace) return false;
    clearChat(); Object.assign(app, result); return true;
  } catch (error) { formError(error.message); return false; }
  finally { busy = false; setBusy(false); }
}
function setBusy(value) { document.querySelectorAll('[data-submit]').forEach(b => { if (value) { if (!('busyDisabled' in b.dataset)) b.dataset.busyDisabled = String(b.disabled); b.disabled = true; } else if ('busyDisabled' in b.dataset) { b.disabled = b.dataset.busyDisabled === 'true'; delete b.dataset.busyDisabled; } }); }
function toast(message, error = false) {
  $('#toast-root').innerHTML = `<div class="toast${error ? ' error' : ''}" role="status">${icon(error ? 'alert' : 'check')}<span>${e(message)}</span></div>`;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => $('#toast-root').replaceChildren(), 5500);
}
function formError(message) {
  const target = $('#form-error'); if (target) { target.innerHTML = `<div class="error-message" role="alert">${e(message)}</div>`; target.scrollIntoView({ block: 'nearest' }); }
  else toast(message, true);
}
function move(next, options = {}) {
  page = pages[next] ? next : 'overview'; filter = options.filter || 'all'; query = options.query || ''; supplier = options.supplier || ''; pageIndex = 0; closeOverlay();
  history.replaceState(null, '', '#' + page); $('#sidebar').classList.remove('open'); render(); window.scrollTo(0,0);
}
function render() {
  if (!app) return;
  const open = app.orders.filter(o => o.analysis.issues.length && o.status !== 'resolved');
  $('#nav').innerHTML = Object.entries(pages).map(([id,[label, image]]) => `<button class="nav-item${page === id ? ' active' : ''}" data-page="${id}" ${page === id ? 'aria-current="page"' : ''}>${icon(image)}<span>${label}</span>${id === 'exceptions' && open.length ? `<span class="nav-count">${open.length}</span>` : ''}</button>`).join('');
  $('#page-label').textContent = pages[page][0]; $('#sample-tag').hidden = !app.state.demo;
  $('#today').textContent = new Date().toLocaleDateString('en-US',{ month:'short',day:'numeric',year:'numeric' });
  const renderers = { work: workPage, receiving: receivingPage, assistant: assistantPage, overview: overview, orders: orderPage, exceptions: orderPage, documents: documentPage, suppliers: supplierPage, audit: auditPage };
  $('#main').innerHTML = renderers[page]();
  bindSearch();
  applyPermissions();
}
let chat = [], thinking = false;
function clearChat() { chat = []; thinking = false; }
function assistantPage() {
  const ai = app.capabilities.assistant;
  const questions = ['What needs attention first?', 'Which deliveries are late?', 'Show price increases', 'Which orders are unconfirmed?'];
  const log = chat.map(turn => {
    const links = (turn.ids || []).map(id => app.orders.find(o => o.id === id)).filter(Boolean);
    return `<article class="agent-turn"><div class="agent-question">${e(turn.question)}</div>
      <strong>${icon('spark')}${turn.mode === 'ai' ? 'SupplySignal AI' : turn.mode === 'rules' ? (ai ? 'AI unavailable · Quick report' : 'Quick report') : 'SupplySignal'}</strong>
      <div class="agent-answer">${e(turn.answer)}</div>
      ${links.length ? '<small>Review matching lines · up to 8 shown</small>' : ''}
      ${links.map(o => `<button class="agent-source" data-order="${e(o.id)}"><b>${e(o.po)} · ${e(o.line)}</b><span>${e(o.supplier)} · ${e(o.sku)}</span>${icon('chevron')}</button>`).join('')}</article>`;
  }).join('');
  return `<section class="agent">
    <div class="card-tools"><div class="eyebrow">${ai ? 'Local AI · Read only' : 'Quick reports · No AI model'}</div>
    ${chat.length ? '<button class="text-button" data-action="clear-chat">New chat</button>' : ''}</div>
    <h1>${chat.length ? 'Purchasing assistant' : 'What needs your attention?'}</h1>
    <p class="subtitle">${ai ? 'Ask about your orders or draft a supplier message. Check the linked lines before acting.' : 'Choose a report or search by PO number. Open the Desktop app with Ollama for AI chat.'}</p>
    ${!app.orders.length ? welcome() : `<div aria-live="polite">${log}</div>
    <form id="agent-form" class="card">
      <textarea maxlength="800" required aria-label="Ask about your orders" placeholder="${ai ? 'Ask about delays, prices, or a specific PO…' : 'Enter a PO number or report topic…'}" rows="3" ${thinking?'disabled':''}></textarea>
      <div class="card-tools"><span>${thinking ? 'Checking your orders…' : num(app.orders.length) + ' order lines · ' + num(suppliers().length) + ' suppliers'}</span>
      <button class="btn btn-primary" ${thinking?'disabled':''}>${icon('spark')}${ai?'Ask':'Run report'}</button></div>
    </form>
    <div class="agent-prompts">${questions.map(q=>`<button class="btn btn-small" data-prompt="${e(q)}" ${thinking?'disabled':''}>${e(q)}</button>`).join('')}</div>`}
  </section>`;
}
function refreshChat() {
  if (!app || page !== 'assistant') return;
  render();
  $('#agent-form')?.scrollIntoView({block:'nearest'});
  $('#agent-form textarea')?.focus({preventScroll:true});
}
document.addEventListener('click', event => {
  const prompt = event.target.closest('[data-prompt]');
  if (prompt && !thinking) {
    $('#agent-form textarea').value = prompt.dataset.prompt;
    $('#agent-form').requestSubmit();
  }
  if (event.target.closest('[data-action="clear-chat"]')) { clearChat(); refreshChat(); }
});
document.addEventListener('keydown', event => {
  if (event.target.matches('#agent-form textarea') && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault(); event.target.form.requestSubmit();
  }
});
document.addEventListener('submit', async event => {
  if (event.target.id !== 'agent-form') return;
  event.preventDefault();
  const question = $('textarea', event.target).value.trim();
  if (!question || thinking) return;
  const thread = chat;
  const history = chat.slice(-2).flatMap(t => [{role:'user',content:t.question},{role:'assistant',content:t.answer.slice(0,1200)}]);
  const turn = {question,answer:'Checking your workspace…'};
  thread.push(turn);
  if (thread.length > 12) thread.shift();
  thinking = true; refreshChat();
  try {
    const result = await api('/api/assistant',{method:'POST',body:{question,history,revision:app.revision}});
    Object.assign(turn,result);
  } catch (error) { turn.answer = error.message; }
  finally { if (thread === chat) { thinking = false; refreshChat(); } }
});

function actions() { return `<div class="heading-actions"><button class="btn" data-action="import">${icon('upload')}Import orders</button><button class="btn btn-primary" data-action="confirmation">${icon('plus')}Add confirmation</button></div>`; }
function heading(title, subtitle, right = actions(), eyebrow = 'Purchasing operations') { return `<div class="page-heading"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p class="subtitle">${subtitle}</p></div>${right}</div>`; }
function metrics() {
  const open = app.orders.filter(o => o.analysis.issues.length && o.status !== 'resolved');
  const critical = open.filter(o => o.analysis.severity === 'critical').length;
  const currencies = [...new Set(open.map(o => o.currency))];
  const flaggedValue = currencies.length > 1 ? `${currencies.length}<small>currencies</small>` : money(open.reduce((s,o) => s + o.quantity * o.price,0), currencies[0] || 'USD', true);
  const awaiting = app.orders.filter(o => !o.confirmation).length;
  const data = [ ['Open exceptions', open.length, 'alert', 'alert', `<span class="tiny-dot"></span><span class="emphasis">${critical} critical</span><span>require attention</span>`], ['PO value flagged', flaggedValue, 'trend','green', `${currencies.length > 1 ? 'See each currency in purchase orders' : 'Current PO value of open flagged lines'}`], ['Awaiting confirmation', awaiting, 'clock','', `${awaiting ? 'Supplier response still needed' : 'All order lines accounted for'}`], ['Suppliers monitored', suppliers().length, 'building','', `${app.orders.length} active purchase-order lines`] ];
  return `<div class="metrics">${data.map(([label,val,img,cls,meta]) => `<div class="metric"><div class="metric-top"><span>${label}</span><span class="metric-icon ${cls}">${icon(img)}</span></div><div class="metric-value">${val}</div><div class="metric-meta">${meta}</div></div>`).join('')}</div>`;
}
function welcome() { return `<div class="card empty-state"><div class="empty-icon">${icon('box')}</div><h2>Your purchasing workspace starts here.</h2><p>Import open purchase orders, add supplier confirmations, and turn changes in quantity, price, or delivery into a clear action list.</p><div class="empty-actions"><button class="btn btn-primary" data-action="demo" data-submit>${icon('spark')}Explore sample workspace</button><button class="btn" data-action="import">${icon('upload')}Import your orders</button></div><p class="muted-note">The sample contains synthetic records for an industrial distributor.</p></div>`; }
function overview() {
  const title = heading('A clearer signal. Fewer surprises.', 'See what changed, understand the impact, and keep your orders moving.');
  if (!app.orders.length) return title + welcome();
  const attention = sorted(app.orders.filter(o => o.analysis.issues.length && o.status !== 'resolved')).slice(0,5);
  return title + metrics() + `<section class="card"><div class="card-head"><div><h2>Needs your attention <span class="pill-count">${app.orders.filter(o => o.analysis.issues.length && o.status !== 'resolved').length}</span></h2><p>Supplier changes, prioritized for review.</p></div><button class="btn btn-small" data-page="exceptions">${icon('filter')}View all exceptions</button></div>${attention.length ? table(attention) : '<div class="empty-state"><h2>You’re all caught up.</h2><p>There are no unresolved discrepancies in reviewed confirmations.</p></div>'}<div class="card-foot"><span>Compared against your purchase-order commitments</span><span>Updated ${new Date().toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})}</span></div></section><div class="lower-grid">${mixCard()}${supplierPulse()}${activityCard()}</div>`;
}
function sorted(list) { if (tableSort !== 'priority') return [...list].sort((a,b) => String(a[tableSort] || '').localeCompare(String(b[tableSort] || ''), undefined, { numeric: true }) * sortDirection); const rank = { critical:0, high:1, medium:2, awaiting:3, clear:4 }; return [...list].sort((a,b) => rank[a.analysis.severity] - rank[b.analysis.severity] || a.requestedDate.localeCompare(b.requestedDate)); }
function table(list, all = false) {
  const header=(label,key)=>`<th aria-sort="${tableSort===key?(sortDirection===1?'ascending':'descending'):'none'}"><button class="sort-button" data-sort="${key}">${label}${tableSort===key?(sortDirection===1?' ↑':' ↓'):''}</button></th>`;
  return `<div class="table-wrap ${compactTable?'compact-table':''}"><table><thead><tr><th><input type="checkbox" data-select-page aria-label="Select displayed lines"></th>${header('Purchase order / supplier','po')}${header('Item','sku')}${header('Required / promised','requestedDate')}<th>What needs attention</th>${header('Owner / next action','owner')}${header('Follow-up / last contact','followUpDate')}<th>Review</th></tr></thead><tbody>${list.map(o => `<tr data-order="${e(o.id)}" class="row-link${activeOrder===o.id?' selected-row':''}"><td><input type="checkbox" data-select-order="${e(o.id)}" aria-label="Select ${e(o.po)} line ${e(o.line)}" ${selectedOrders.has(o.id)?'checked':''}></td><td><div class="primary-text mono">${e(o.po)} · ${e(o.line)}</div><div class="secondary-text">${e(o.supplier)}</div></td><td><div class="primary-text mono">${e(o.sku)}</div><div class="secondary-text">${num(o.quantity)} ${e(o.unit)}</div></td><td>${fmtDate(o.requestedDate)}<div class="secondary-text ${o.analysis.daysLate>0?'late':''}">${o.confirmation?fmtDate(o.confirmation.deliveryDate):'Unconfirmed'}</div></td><td><span class="badge ${o.status}">${statusLabel(o.status)}</span><div class="secondary-text">${o.analysis.issues.map(i=>e(i.detail)).join(' ')|| (o.confirmation?'Within tolerances':'Supplier response needed')}</div></td><td>${e(o.owner||'Unassigned')}<div class="secondary-text">${e(o.nextAction||'Set next action')}</div></td><td><span class="${o.followUpDate&&o.followUpDate<todayISO()&&o.status!=='resolved'?'late':''}">${o.followUpDate?fmtDate(o.followUpDate):'Not scheduled'}</span><div class="secondary-text">Last: ${o.lastContact?fmtDate(o.lastContact):'No contact recorded'}</div></td><td><button class="btn btn-small" data-order="${e(o.id)}" aria-label="Review ${e(o.po)} line ${e(o.line)}">Review</button></td></tr>`).join('')}</tbody></table></div>`;
}

function mixCard() {
  const types = [{key:'delay',label:'Delivery delays',color:'#c5a168'}, {key:'quantity',label:'Quantity changes',color:'#db9f85'}, {key:'price',label:'Price increases',color:'#ab9ac3'}, {key:'review',label:'Needs review',color:'#87acbf'}];
  const issues = app.orders.filter(o=>o.status !== 'resolved').flatMap(o=>o.analysis.issues);
  let offset = 0; const circ = 2*Math.PI*42;
  const arcs = types.map(t => { t.count = issues.filter(i=>i.type===t.key).length; const length = issues.length ? t.count/issues.length*circ : 0; const arc = `<circle cx="60" cy="60" r="42" fill="none" stroke="${t.color}" stroke-width="10" stroke-dasharray="${Math.max(0,length-2)} ${circ}" stroke-dashoffset="${-offset}" transform="rotate(-90 60 60)"/>`; offset += length; return t.count ? arc : ''; }).join('');
  return `<section class="card"><div class="card-head"><div><h2>Exception mix</h2><p>Open flags across order lines</p></div></div><div class="donut-wrap"><svg class="donut" viewBox="0 0 120 120" role="img" aria-label="${issues.length} open discrepancy flags"><circle cx="60" cy="60" r="42" fill="none" stroke="#f0f4f1" stroke-width="10"/>${arcs}<text x="60" y="61" text-anchor="middle" font-size="26" font-weight="600">${issues.length}</text><text x="60" y="78" text-anchor="middle" font-size="9" fill="#81958c">open flags</text></svg><div class="legend">${types.map(t=>`<div class="legend-row"><span class="swatch" style="background:${t.color}"></span>${t.label}<strong>${t.count}</strong></div>`).join('')}</div></div></section>`;
}
function supplierPulse() {
  return `<section class="card"><div class="card-head"><div><h2>Supplier pulse</h2><p>Order lines with open exceptions</p></div><button class="text-button" data-page="suppliers">View suppliers</button></div><div class="supplier-list">${suppliers().slice(0,4).map(s=>{const all=app.orders.filter(o=>o.supplier===s), open=all.filter(o=>o.status!=='resolved'&&o.analysis.issues.length);return `<div class="supplier-row">${avatar(s)}<div class="supplier-info"><div class="supplier-name"><span>${e(s)}</span><span>${open.length} / ${all.length}</span></div><div class="bar-track"><div class="bar-fill" style="width:${open.length/all.length*100}%"></div></div></div></div>`;}).join('')}</div></section>`;
}
function activityCard() { return `<section class="card"><div class="card-head"><div><h2>Recent activity</h2><p>A record of the work behind your orders</p></div></div><div class="activity-list">${app.state.audit.slice(0,3).map(a=>`<div class="activity"><span class="activity-icon">${icon(a.message.includes('Imported')?'upload':'check')}</span><div><p>${e(a.message)}</p><small>${e(a.subject)} · ${e(fullDate(a.at))}</small></div></div>`).join('') || '<div class="empty-small">Your workspace activity will appear here.</div>'}</div></section>`; }
function filteredOrders() {
  let rows = app.orders;
  if (page === 'exceptions') rows = rows.filter(o=>o.analysis.issues.length);
  if (filter === 'all' && page === 'exceptions') rows = rows.filter(o=>o.status !== 'resolved');
  else if (filter === 'critical') rows = rows.filter(o=>o.analysis.severity === 'critical' && o.status !== 'resolved');
  else if (filter === 'in_review') rows = rows.filter(o=>o.status === 'in_review');
  else if (filter === 'resolved') rows = rows.filter(o=>o.status === 'resolved');
  else if (filter === 'awaiting') rows = rows.filter(o=>!o.confirmation);
  if (supplier) rows = rows.filter(o=>o.supplier === supplier);
  if (query) { const q = query.toLowerCase(); rows = rows.filter(o=>[o.po,o.sku,o.supplier,o.description,o.owner].some(v=>v.toLowerCase().includes(q))); }
  return sorted(rows);
}
function orderPage() {
  const isException = page === 'exceptions'; const rows = filteredOrders(); const max = Math.max(1,Math.ceil(rows.length/PAGE_SIZE)); pageIndex = Math.min(pageIndex,max-1);
  return heading(isException ? 'Exceptions, in focus.' : 'Every order. Every commitment.', isException ? 'Review the changes that need a decision, with the evidence beside them.' : 'Your purchase orders and the latest supplier commitments, side by side.') + (app.orders.length ? `<section class="card"><div class="card-head"><h2>${isException?'Exception queue':'Purchase-order lines'}</h2><a class="btn btn-small" href="/api/export" download>${icon('download')}Export CSV</a></div><div class="tabs">${[[ 'all',isException?'Open exceptions':'All orders'],['critical','Critical'],['in_review','In review'],...(!isException?[['awaiting','Awaiting']]:[]),['resolved','Resolved']].map(([id,label])=>`<button class="tab${filter===id?' active':''}" data-filter="${id}">${label}</button>`).join('')}</div><div class="filters"><label class="search-box">${icon('search')}<input id="order-search" aria-label="Search purchase orders" placeholder="Search PO, supplier, or item…" value="${e(query)}"></label><select id="supplier-filter" aria-label="Filter by supplier"><option value="">All suppliers</option>${suppliers().map(s=>`<option ${supplier===s?'selected':''}>${e(s)}</option>`).join('')}</select><span class="muted-note">${rows.length} matching lines</span></div>${viewTools()}<div id="order-results">${rows.length?table(rows.slice(pageIndex*PAGE_SIZE,(pageIndex+1)*PAGE_SIZE),true):'<div class="empty-state"><h2>No matching order lines.</h2><p>Try a different filter or search term.</p></div>'}</div><div class="card-foot"><span>${rows.length ? `${pageIndex*PAGE_SIZE+1}–${Math.min((pageIndex+1)*PAGE_SIZE,rows.length)} of ${rows.length} lines` : 'No results'}</span><div class="pagination"><button class="btn btn-small" data-action="previous" ${pageIndex===0?'disabled':''}>Previous</button><span class="page-number">${pageIndex+1} / ${max}</span><button class="btn btn-small" data-action="next" ${pageIndex>=max-1?'disabled':''}>Next</button></div></div></section>` : welcome());
}
function bindSearch() {
  const search = $('#order-search'); if (search) search.addEventListener('input',event=>{query=event.target.value;pageIndex=0;const pos=search.selectionStart;render();const next=$('#order-search');next.focus();next.setSelectionRange(pos,pos);});
  $('#supplier-filter')?.addEventListener('change',event=>{supplier=event.target.value;pageIndex=0;render();});
}
function documentPage() {
  return heading('The evidence behind every change.', 'Keep supplier confirmations connected to the commitments you review.', `<div class="heading-actions"><button class="btn btn-primary" data-action="upload">${icon('upload')}Upload document</button></div>`, 'Source documents') + `<div class="info-strip${app.capabilities.extraction?'':' warning'}">${icon(app.capabilities.extraction?'spark':'file')}<span>${app.capabilities.extraction?'AI extraction is connected. Extracted values remain suggestions until you review and save them.':'AI extraction is not connected. Store PDFs, images, and email files here, then review and enter confirmation details manually.'}</span></div>` + (app.documents.length ? `<div class="document-grid">${app.documents.map(d=>`<article class="card document-card"><div class="document-top"><span class="document-type">${e(d.filename.split('.').at(-1).toUpperCase())}</span><button class="icon-button" data-delete-document="${e(d.id)}" aria-label="Delete ${e(d.filename)}">${icon('close')}</button></div><h3>${e(d.filename)}</h3><p>${(d.size/1024).toFixed(0)} KB · ${e(fullDate(d.created_at || new Date().toISOString()))}</p><div class="document-actions"><a class="btn btn-small" href="/api/documents/${e(d.id)}" target="_blank" rel="noopener">View source</a><button class="btn btn-small" data-use-document="${e(d.id)}">Review confirmation</button></div></article>`).join('')}</div>` : `<div class="card empty-state"><div class="empty-icon">${icon('file')}</div><h2>Keep the source close.</h2><p>Upload supplier confirmations as PDF, JPG, PNG, TXT, or EML files. Each document stays private to this workspace.</p><button class="btn btn-primary" data-action="upload">${icon('upload')}Upload your first document</button></div>`);
}
function supplierPage() {
  return heading('A closer look at your suppliers.', 'Current confirmation coverage and discrepancies across your imported orders.', '', 'Supplier visibility') + (suppliers().length ? `<div class="supplier-cards">${suppliers().map(s=>{const list=app.orders.filter(o=>o.supplier===s), confirmed=list.filter(o=>o.confirmation), open=list.filter(o=>o.status!=='resolved'&&o.analysis.issues.length), delayed=list.filter(o=>o.analysis.issues.some(i=>i.type==='delay'));return `<article class="card supplier-card"><div class="supplier-card-head">${avatar(s)}<div><h3>${e(s)}</h3><p>${new Set(list.map(o=>o.po)).size} purchase orders in this workspace</p></div></div><div class="supplier-stats"><div><strong>${confirmed.length}/${list.length}</strong><span>Lines confirmed</span></div><div><strong>${open.length}</strong><span>Open exceptions</span></div><div><strong>${delayed.length}</strong><span>Delayed commitments</span></div></div>${supplierPerformance(list)}<p class="muted-note">${e(app.state.contacts?.find(c=>c.supplier===s)?.email||'No supplier contact saved')}</p>${canWrite()?`<button class="btn btn-small" data-contact="${e(s)}">Edit contact</button>`:''}<button class="btn btn-small" data-supplier="${e(s)}">Review supplier orders</button></article>`;}).join('')}</div>` : welcome());
}
function auditPage() {
  return heading('A clear record of every decision.', 'Imports, reviewed confirmations, workflow changes, and tolerance updates.', '', 'Workspace activity') + `<section class="card"><div class="card-head"><h2>Audit history</h2><span class="muted-note">${app.state.audit.length} retained events</span></div>${app.state.audit.length ? `<div class="table-wrap"><table class="audit-table"><thead><tr><th>When</th><th>Activity</th><th>Reference</th><th>Actor</th></tr></thead><tbody>${app.state.audit.map(a=>`<tr><td>${e(fullDate(a.at))}</td><td>${e(a.message)}</td><td>${e(a.subject)}</td><td>${e(a.actor)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state"><h2>Your decisions will appear here.</h2><p>Start by importing purchase orders or loading the sample workspace.</p></div>'}</section>`;
}
function closeOverlay() { document.body.classList.remove('review-open'); $('#overlay-root').replaceChildren(); activeOrder=''; if(priorFocus?.isConnected) priorFocus.focus(); }
function modal(title, subtitle, content, footer, wide = false) {
  document.body.classList.remove('review-open');
  priorFocus=document.activeElement;
  $('#overlay-root').innerHTML=`<div class="modal-backdrop"><section class="modal${wide?' wide':''}" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-header"><div><h2 id="modal-title">${title}</h2><p>${subtitle}</p></div><button class="icon-button" data-action="close" aria-label="Close dialog">${icon('close')}</button></div><div class="modal-body"><div id="form-error"></div>${content}</div><div class="modal-footer">${footer}</div></section></div>`;
  applyPermissions();
  requestAnimationFrame(()=>$('.modal input:not([type=file]),.modal select,.modal button')?.focus());
}
let importMapping = null;
function openImport() {
  importCSV=''; importMapping=null; chosenFile=null;
  modal('Refresh purchase orders','Review new and changed lines before applying an order export.',`<label class="dropzone" id="import-drop">${icon('upload')}<strong>Choose a CSV file or drop it here</strong><small>Up to 2,000 lines · 1 MB maximum</small><input id="csv-file" type="file" accept=".csv,text/csv"></label><div class="form-grid"><div class="field"><label for="import-mode">Import mode</label><select id="import-mode"><option value="refresh">Refresh existing lines and add new lines</option><option value="new">Add new lines only</option></select></div><div class="field"><label for="import-template">Column template</label><select id="import-template"><option value="">Match standard column names</option>${(app.state.importTemplates||[]).map((t,i)=>`<option value="${i}">${e(t.name)}</option>`).join('')}</select></div></div><div id="column-mapping"></div><div id="import-preview"></div><p class="muted-note">Confirmations, owners, receipts, notes and decisions are retained. Changed lines reopen for review. Missing lines are never deleted. Supplier, item, unit and currency changes require separate review.</p><button class="text-button" data-action="template">Download CSV template</button>`,`<button class="btn" data-action="close">Cancel</button><button class="btn btn-primary" data-action="import-save" data-submit disabled>Apply reviewed import</button>`,true);
  bindDrop($('#import-drop'),handleCSV);
  $('#csv-file').addEventListener('change',event=>handleCSV(event.target.files[0]));
  $('#import-template').addEventListener('change',()=>{if(importCSV) mapImport();});
  $('#import-mode').addEventListener('change',previewMappedImport);
}
async function handleCSV(file) {
  if(!file) return;
  try { if(file.size>1e6) throw new Error('Choose a CSV file smaller than 1 MB.'); importCSV=await file.text(); mapImport(); }
  catch(error){ importCSV=''; $('[data-action="import-save"]').disabled=true; formError(error.message); }
}
function mapImport() {
  try {
    const rows=parseCSV(importCSV,null,false), headers=Object.keys(rows[0]);
    const saved=app.state.importTemplates?.[Number($('#import-template').value)];
    importMapping=Object.fromEntries(IMPORT_COLUMNS.map(k=>[k,$('#import-template').value!==''&&saved?saved.mapping[k]||'':headers.includes(k)?k:'']));
    $('#column-mapping').innerHTML=`<details open><summary>Map columns</summary><div class="mapping-grid">${IMPORT_COLUMNS.map((k,i)=>`<div class="field"><label for="map-${k}">${e(k)}${i<7?' *':''}</label><select id="map-${k}" data-map="${k}"><option value="">${i<7?'Choose column':'Not supplied'}</option>${headers.map(h=>`<option value="${e(h)}"${h===importMapping[k]?' selected':''}>${e(h)}</option>`).join('')}</select></div>`).join('')}</div><div class="inline-tools"><input id="template-name" maxlength="80" placeholder="Template name" aria-label="Import template name"><button class="btn btn-small" data-action="save-import-template">Save mapping</button></div></details>`;
    document.querySelectorAll('[data-map]').forEach(el=>el.addEventListener('change',()=>{importMapping[el.dataset.map]=el.value;previewMappedImport();}));
    previewMappedImport();
  } catch(error){$('[data-action="import-save"]').disabled=true;formError(error.message);}
}
function previewMappedImport() {
  try {
    const preview=previewImport(app.state,importCSV,importMapping);
    $('#form-error').replaceChildren();
    $('#import-preview').innerHTML=`<div class="import-counts"><strong>${preview.counts.new} new</strong><strong>${preview.counts.changed} changed</strong><span>${preview.counts.unchanged} unchanged</span></div><div class="preview-table import-review"><table><thead><tr><th>PO / line</th><th>Result</th><th>Changes</th></tr></thead><tbody>${preview.lines.map(l=>`<tr><td>${e(l.order.po)} / ${e(l.order.line)}</td><td>${e(l.kind)}</td><td>${l.changed.map(k=>`${e(k)}: ${e(l.previous[k])} → <strong>${e(l.order[k])}</strong>`).join('<br>')||'—'}</td></tr>`).join('')}</tbody></table></div>`;
    if($('#import-mode').value==='new' && preview.lines.some(l=>l.kind!=='new')) throw new Error('Existing lines found. Choose refresh mode to update this export.');
    $('[data-action="import-save"]').disabled=false;
  } catch(error){$('[data-action="import-save"]').disabled=true;formError(error.message);}
}

function download(name,content,type='text/csv;charset=utf-8') {const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function template() { const date=new Date(Date.now()+14*86400000).toISOString().slice(0,10);download('supplysignal_import_template.csv',`po_number,line,supplier,sku,description,quantity,unit_price,currency,unit,delivery_date,owner\r\nPO-20001,10,Example Supplier,PART-001,Example component,100,8.50,USD,EA,${date},Cal\r\n`); }
function bindDrop(el, handler) { if(!el)return;el.addEventListener('dragover',event=>{event.preventDefault();el.classList.add('dragging');});el.addEventListener('dragleave',()=>el.classList.remove('dragging'));el.addEventListener('drop',event=>{event.preventDefault();el.classList.remove('dragging');handler(event.dataTransfer.files[0]);}); }
function openUpload() {
  chosenFile=null;
  modal('Add a supplier document','Store the source, then connect it to a reviewed confirmation.',`<label class="dropzone" id="document-drop">${icon('upload')}<strong>Choose a file or drop it here</strong><small>PDF, JPG, PNG, TXT, or EML · up to 8 MB</small><input id="document-file" type="file" accept=".pdf,.jpg,.jpeg,.png,.txt,.eml"></label><div id="file-summary"></div><div class="info-strip${app.capabilities.extraction?'':' warning'}">${icon(app.capabilities.extraction?'spark':'file')}<span>${app.capabilities.extraction?'You can extract suggested line items after uploading. All suggestions require review.':'AI extraction is not connected. You can still upload the document and enter confirmation details manually.'}</span></div>`,`<button class="btn" data-action="close">Cancel</button><button class="btn btn-primary" data-action="upload-save" data-submit disabled>Upload document</button>`);
  const select=file=>{if(!file)return;if(file.size>8*1024*1024){formError('Choose a file up to 8 MB.');return;}chosenFile=file;$('#file-summary').innerHTML=`<div class="file-chosen">${icon('file')}<span>${e(file.name)} · ${(file.size/1024).toFixed(0)} KB</span></div>`;$('[data-action="upload-save"]').disabled=false;};
  bindDrop($('#document-drop'),select);$('#document-file').addEventListener('change',ev=>select(ev.target.files[0]));
}
async function uploadSave() {
  if(!chosenFile||busy)return;busy=true;setBusy(true);
  try {const form=new FormData();form.append('file',chosenFile);const doc=await api('/api/documents',{method:'POST',form});doc.created_at=new Date().toISOString();app.documents.unshift(doc);closeOverlay();render();toast('Document saved to your workspace.');if(app.orders.length)openConfirmation('',doc.id);else move('documents');}
  catch(error){formError(error.message);}finally{busy=false;setBusy(false);}
}
function field(label,name,value,type='text',extra='') {return `<div class="field"><label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" value="${e(value)}" ${extra}></div>`;}
function openConfirmation(id='',documentId='') {
  if(!app.orders.length){toast('Import purchase orders before adding a confirmation.');openImport();return;}
  extracted=null; selectedDocument=app.documents.find(d=>d.id===documentId)||null;
  const o=app.orders.find(o=>o.id===id)||app.orders.find(o=>!o.confirmation)||app.orders[0];
  modal('Review supplier confirmation','Compare the source with the order. Save only the values you have checked.',`<form id="confirmation-form"><div class="field"><label for="confirmation-order">Purchase-order line</label><select id="confirmation-order" name="id">${app.orders.map(x=>`<option value="${e(x.id)}"${x.id===o.id?' selected':''}>${e(x.po)} · ${e(x.sku)} · ${e(x.supplier)}</option>`).join('')}</select></div><div class="field"><label for="source-document">Source document</label><select id="source-document"><option value="">Manual entry / source excerpt</option>${app.documents.map(d=>`<option value="${e(d.id)}"${documentId===d.id?' selected':''}>${e(d.filename)}</option>`).join('')}</select><small>Attach an uploaded document to preserve the evidence behind this commitment.</small></div><div id="extract-controls">${extractionControls()}</div><div id="extraction-results"></div><div class="divider">CONFIRMED VALUES</div><div id="confirmation-fields">${confirmationFields(o)}</div><div class="field"><label for="source-text">Source excerpt / review notes</label><textarea id="source-text" name="sourceText" maxlength="3000" placeholder="Paste the relevant passage from the supplier confirmation…">${e(o.confirmation?.sourceText||'')}</textarea></div><div class="info-strip">${icon('check')}<span>Saving marks these values as reviewed and reopens the order for discrepancy checks. Ship dates do not substitute for delivery dates.</span></div></form>`,`<button class="btn" data-action="close">Cancel</button><button class="btn btn-primary" data-action="confirmation-save" data-submit>${icon('check')}Save reviewed confirmation</button>`);
  $('#confirmation-order').addEventListener('change',ev=>{const next=app.orders.find(x=>x.id===ev.target.value);$('#confirmation-fields').innerHTML=confirmationFields(next);$('#source-text').value=next.confirmation?.sourceText||'';});
  $('#source-document').addEventListener('change',ev=>{selectedDocument=app.documents.find(d=>d.id===ev.target.value)||null;$('#extract-controls').innerHTML=extractionControls();$('#extraction-results').replaceChildren();extracted=null;});
}
function extractionControls(){return selectedDocument?`<div class="source-actions"><a class="btn btn-small" href="/api/documents/${e(selectedDocument.id)}" target="_blank" rel="noopener">${icon('file')}View source</a>${app.capabilities.extraction?`<button type="button" class="btn btn-small" data-action="extract" data-submit>${icon('spark')}Extract suggestions</button>`:'<span class="muted-note">AI extraction not connected · manual review available</span>'}</div>`:'';}
function confirmationFields(o){const c=o.confirmation;return `<div class="form-grid">${field('Confirmed quantity','confirmed-quantity',c?.quantity??o.quantity,'number','min="0" step="any" required')}${field('Confirmed unit price','confirmed-price',c?.price??o.price,'number','min="0" step="any" required')}${field('Currency','confirmed-currency',c?.currency??o.currency,'text','maxlength="3" required')}${field('Unit of measure','confirmed-unit',c?.unit??o.unit,'text','maxlength="20" required')}${field('Confirmed delivery date','confirmed-date',c?.deliveryDate??'','date')}${field('Ship date (optional)','ship-date',c?.shipDate??'','date')}</div><div class="field"><div class="card-tools"><span class="field-label">Split delivery schedule (optional)</span><button type="button" class="text-button" data-action="add-schedule">Add delivery</button></div><small>When provided, scheduled quantities determine the total. The final delivery determines the delay.</small></div><div id="schedule-rows">${(c?.schedule||[]).map(s=>scheduleRow(s)).join('')}</div>`;}
function scheduleRow(s={quantity:'',deliveryDate:''}){return `<div class="schedule-row"><div class="field"><label>Delivery quantity<input class="schedule-qty" type="number" min="0" step="any" value="${e(s.quantity)}" required></label></div><div class="field"><label>Delivery date<input class="schedule-date" type="date" value="${e(s.deliveryDate)}" required></label></div><button type="button" class="icon-button" data-action="remove-schedule" aria-label="Remove delivery">${icon('close')}</button></div>`;}
async function saveConfirmation(){const form=$('#confirmation-form');if(!form.reportValidity())return;const id=$('#confirmation-order').value;const o=app.orders.find(o=>o.id===id);const old=o.confirmation;const schedule=[...document.querySelectorAll('.schedule-row')].map(r=>({quantity:$('.schedule-qty',r).value,deliveryDate:$('.schedule-date',r).value}));const sourceId=selectedDocument?.id||'';const confirmation={quantity:$('#confirmed-quantity').value,price:$('#confirmed-price').value,currency:$('#confirmed-currency').value,unit:$('#confirmed-unit').value,deliveryDate:$('#confirmed-date').value,shipDate:$('#ship-date').value,schedule,sourceId,sourceName:selectedDocument?.filename||(old?.sourceName||'Manual confirmation'),sourceText:$('#source-text').value};if(await command('confirmation',{id,confirmation})){closeOverlay();render();openOrder(id);toast('Confirmation saved. Discrepancies have been recalculated.');}}
async function extractSuggestions(){if(!selectedDocument||busy)return;busy=true;setBusy(true);$('#extraction-results').innerHTML='<div class="loading"><span class="spinner"></span>Reading the source document…</div>';try{extracted=await api('/api/extract',{method:'POST',body:{id:selectedDocument.id}});$('#extraction-results').innerHTML=`<div class="info-strip warning">${icon('spark')}<span>AI suggestions require review. Check part numbers, units, prices, and dates against the source.${extracted.warnings.length?'<br>'+extracted.warnings.map(e).join('<br>'):''}</span></div>${extracted.lines.length?`<div class="field"><label for="candidate-line">Suggested document line</label><select id="candidate-line">${extracted.lines.map((l,i)=>`<option value="${i}">${e(l.po_number||'PO unspecified')} · ${e(l.sku||'Part unspecified')} · quantity ${e(l.quantity??'unknown')}</option>`).join('')}</select></div><button type="button" class="btn btn-small" data-action="apply-suggestion">Populate for review</button>`:'<p class="muted-note">No line items could be identified. Enter the confirmation manually.</p>'}`;}catch(error){$('#extraction-results').replaceChildren();formError(error.message);}finally{busy=false;setBusy(false);}}
function applySuggestion(){const l=extracted?.lines[Number($('#candidate-line')?.value)];if(!l)return;const matches=app.orders.filter(o=>o.po===l.po_number&&o.sku===l.sku&&(!l.line||o.line===String(l.line)));if(matches.length===1){$('#confirmation-order').value=matches[0].id;$('#confirmation-fields').innerHTML=confirmationFields(matches[0]);}else toast('Select the matching purchase-order line before saving.');const map={'confirmed-quantity':'quantity','confirmed-price':'unit_price','confirmed-currency':'currency','confirmed-unit':'unit','confirmed-date':'delivery_date','ship-date':'ship_date'};for(const[id,key]of Object.entries(map))$('#'+id).value=l[key]??'';$('#schedule-rows').replaceChildren();if(Array.isArray(l.schedule))l.schedule.slice(0,20).forEach(s=>$('#schedule-rows').insertAdjacentHTML('beforeend',scheduleRow({quantity:s.quantity,deliveryDate:s.delivery_date})));$('#source-text').value=String(l.evidence||'').slice(0,3000);toast('Suggested values populated. Review each field before saving.');}
function openOrder(id) {
  const o=app.orders.find(o=>o.id===id);if(!o)return;
  activeOrder=id;priorFocus=document.activeElement;document.body.classList.add('review-open');
  const c=o.confirmation, accepted=o.acceptedCommitment, original=o.originalPO||o, receipts=receiptSummary(o);
  const comparisons=[['Quantity',num(original.quantity),num(o.quantity),c?num(c.quantity):'—',accepted?num(accepted.quantity):'—'],['Unit price',money(original.price,original.currency),money(o.price,o.currency),c?money(c.price,c.currency):'—',accepted?money(accepted.price,accepted.currency):'—'],['Delivery',fmtDate(original.requestedDate),fmtDate(o.requestedDate),fmtDate(c?.deliveryDate),fmtDate(accepted?.deliveryDate)]];
  $('#overlay-root').innerHTML=`<div class="drawer-backdrop"><section class="drawer" role="dialog" aria-modal="false" aria-labelledby="drawer-title"><div class="drawer-header"><div><div class="eyebrow">Purchase-order review</div><h2 id="drawer-title">${e(o.po)} · ${e(o.line)}</h2><p>${e(o.supplier)} · ${e(o.sku)}</p></div><button class="icon-button" data-action="close" aria-label="Close order review">${icon('close')}</button></div><div class="drawer-body"><div id="form-error"></div><div class="drawer-section">${o.analysis.issues.map(i=>`<div class="issue-item">${icon('alert')}<div><strong>${e(i.label)}</strong><p>${e(i.detail)}</p></div></div>`).join('')||`<p>${c?'Supplier proposal is within current tolerances.':'Awaiting supplier confirmation.'}</p>`}<span class="badge ${o.status}">${statusLabel(o.status)}</span></div><div class="drawer-section"><div class="section-label">Commitments and decision</div><div class="table-wrap"><table><thead><tr><th>Field</th><th>Original PO</th><th>Current PO</th><th>Supplier proposal</th><th>Accepted</th></tr></thead><tbody>${comparisons.map(row=>`<tr>${row.map(v=>`<td>${e(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div><p class="muted-note">Order unit: ${e(o.unit)} · Proposal unit: ${e(c?.unit||'—')}${accepted?' · Accepted '+e(fullDate(accepted.acceptedAt)):''}</p>${c?.schedule?.length?`<p>Split schedule: ${c.schedule.map(d=>`${num(d.quantity)} ${e(c.unit)} on ${fmtDate(d.deliveryDate)}`).join(' · ')}</p>`:''}<div class="source-actions">${canWrite()?`<button class="btn btn-small" data-edit-confirmation="${e(id)}">${c?'Review proposal':'Add confirmation'}</button><button class="btn btn-small" data-action="draft">Draft follow-up</button>`:''}</div></div>${c?`<div class="drawer-section"><div class="section-label">Source evidence</div><strong>${e(c.sourceName)}</strong><p class="source-text">${e(c.sourceText||'No excerpt recorded.')}</p>${c.sourceId?`<a href="/api/documents/${e(c.sourceId)}" target="_blank" rel="noopener">Open source document</a>`:''}</div>`:''}
  <div class="drawer-section"><div class="section-label">Next action</div><form id="workflow-form"><div class="form-grid"><div class="field"><label for="workflow-status">Status</label><select id="workflow-status">${['open','in_review','waiting_supplier','escalated','resolved'].map(v=>`<option value="${v}"${o.status===v?' selected':''}>${statusLabel(v)}</option>`).join('')}</select></div>${field('Owner (name or email)','workflow-owner',o.owner,'text','maxlength="100"')}${field('Next action','workflow-next',o.nextAction||'','text','maxlength="300"')}${field('Follow-up date','workflow-date',o.followUpDate||'','date')}</div><div class="field"><label for="workflow-notes">Notes / closure reason</label><textarea id="workflow-notes" maxlength="3000">${e(o.notes)}</textarea></div>${canWrite()?'<button class="btn btn-primary" data-action="workflow-save" type="button" data-submit>Save next action</button>':''}</form></div>
  ${canWrite()?`<div class="drawer-section"><div class="section-label">Record a decision</div><form id="decision-form" data-id="${e(id)}"><div class="field"><label for="decision-action">Decision</label><select name="action" id="decision-action">${isManager()?'<option value="accept">Accept supplier change</option>':''}<option value="correction">Request correction</option><option value="escalate">Escalate</option>${isManager()?'<option value="close">Close with reason</option>':''}</select></div><div class="field"><label for="decision-reason">Reason</label><textarea id="decision-reason" name="reason" maxlength="3000" required></textarea></div><button class="btn" data-submit>Record decision</button></form></div>`:''}
  <div class="drawer-section"><div class="section-label">Receiving</div><p><strong>${num(receipts.received)}</strong> received · <strong>${num(receipts.outstanding)}</strong> outstanding ${e(o.unit)}</p>${canWrite()?`<button class="btn btn-small" data-receipt="${e(id)}">Record delivery</button>`:''}${(o.receipts||[]).map(r=>`<div class="history-item">${num(r.quantity)} ${e(o.unit)} · ${fmtDate(r.receivedDate)} · ${e(r.reference||'No reference')} ${r.voidedAt?'<strong>Voided</strong>':canWrite()?`<button class="text-button" data-void-receipt="${e(r.id)}" data-line="${e(id)}">Correct</button>`:''}${r.sourceId?` <a href="/api/documents/${e(r.sourceId)}" target="_blank" rel="noopener">Packing slip</a>`:''}</div>`).join('')}</div>
  <div class="drawer-section"><div class="section-label">Correspondence</div>${canWrite()?`<button class="btn btn-small" data-correspondence="${e(id)}">Record email, reply or call</button>`:''}${(o.correspondence||[]).slice().reverse().map(m=>`<details class="history-item"><summary>${e(m.kind)} · ${fmtDate(m.occurredOn)} · ${e(m.subject||'Supplier contact')}</summary><p class="source-text">${e(m.body)}</p><small>${e(m.actor)} · recorded ${e(fullDate(m.at))}</small></details>`).join('')||'<p class="muted-note">No correspondence recorded.</p>'}</div>
  <div class="drawer-section"><div class="section-label">Decision history</div>${(o.decisions||[]).slice().reverse().map(d=>`<div class="history-item"><strong>${e(d.action)}</strong> · ${e(fullDate(d.at))}<p>${e(d.reason)}</p><small>${e(d.actor)}</small></div>`).join('')||'<p class="muted-note">No decisions recorded.</p>'}<details><summary>PO revisions (${o.poHistory?.length||0}) / prior proposals (${o.confirmationHistory?.length||0})</summary>${(o.poHistory||[]).slice().reverse().map(h=>`<p>${e(fullDate(h.at))}: ${h.changed.map(e).join(', ')}</p>`).join('')}${(o.confirmationHistory||[]).slice().reverse().map(h=>`<p>${e(fullDate(h.verifiedAt))}: ${num(h.quantity)} ${e(h.unit)} · ${money(h.price,h.currency)} · ${fmtDate(h.deliveryDate)} ${h.sourceId?`<a href="/api/documents/${e(h.sourceId)}" target="_blank" rel="noopener">Source</a>`:''}</p>`).join('')}</details></div></div></section></div>`;
  applyPermissions(); requestAnimationFrame(()=>$('.drawer button')?.focus());
}
function draftFollowup() {
  const o=app.orders.find(o=>o.id===activeOrder);if(!o)return;
  const contact=app.state.contacts?.find(c=>c.supplier===o.supplier);
  const body=`Hello ${contact?.name||o.supplier+' team'},\n\nPlease review ${o.po}, line ${o.line} (${o.sku}).\n\n${o.analysis.issues.map(i=>`${i.label}: ${i.detail}`).join('\n')||'We are waiting for your order acknowledgment.'}\n\nOur order requests ${num(o.quantity)} ${o.unit} at ${money(o.price,o.currency)}, due ${o.requestedDate}. Please confirm the available quantity, delivery schedule and price.\n\nThank you,\n${o.owner||app.user.name||'Purchasing team'}`;
  openCorrespondence(o.id,'draft',body,`Confirmation review: ${o.po} / ${o.sku}`);
}
function openCorrespondence(id, kind='reply', body='', subject='') {
  const o=app.orders.find(o=>o.id===id), contact=app.state.contacts?.find(c=>c.supplier===o.supplier);
  modal(kind==='draft'?'Supplier follow-up draft':'Record correspondence',`Linked to ${e(o.po)} · line ${e(o.line)}. Record messages you send or receive outside SupplySignal.`, `<p>${contact?.email?'Supplier contact: '+e(contact.email):'Add a supplier email from Suppliers.'}</p><form id="correspondence-form" data-id="${e(id)}"><div class="form-grid"><div class="field"><label for="message-kind">Type</label><select id="message-kind" name="kind">${['draft','sent','reply','call'].map(k=>`<option value="${k}"${k===kind?' selected':''}>${{draft:'Draft (not sent)',sent:'Email already sent',reply:'Supplier reply received',call:'Call note'}[k]}</option>`).join('')}</select></div>${namedField('Contact date','occurredOn',todayISO(),'date',`max="${todayISO()}" required`)}${namedField('Next follow-up','followUpDate',o.followUpDate||'','date')}</div><div class="field"><label for="draft-subject">Subject</label><input id="draft-subject" name="subject" value="${e(subject)}" maxlength="200"></div><div class="field"><label for="draft-body">Message / call note</label><textarea id="draft-body" name="body" rows="9" maxlength="6000" required>${e(body)}</textarea></div><button class="btn btn-primary" data-submit>Save record</button> <button class="btn" data-action="copy-draft" type="button">Copy text</button></form>`, `<button class="btn" data-back-order="${e(id)}">Back to order</button>`);
}

function openSettings(){modal('Workspace settings','Set the tolerances used to flag supplier changes.',`<form id="settings-form"><div class="form-grid">${field('Price increase tolerance (%)','setting-price',app.state.settings.priceTolerance,'number','min="0" max="100" step="0.1" required')}${field('Delivery delay tolerance (days)','setting-days',app.state.settings.dayTolerance,'number','min="0" max="365" step="1" required')}${field('Quantity difference tolerance (units)','setting-quantity',app.state.settings.quantityTolerance,'number','min="0" step="any" required')}</div><p class="muted-note">Flags appear when a difference exceeds the tolerance. Unit and currency mismatches always require review. Price decreases are not flagged.</p><div class="divider">WORKSPACE DATA</div><p class="muted-note">For a complete local backup including documents, accounts and team access, use <code>npm run backup</code>. Restore instructions are in the project README.</p><p class="muted-note">Clearing orders removes imported lines, confirmations, and workflow notes. Uploaded documents and the audit history remain.</p><button type="button" class="btn btn-danger btn-small" data-action="clear-confirm">Clear order data</button></form>`,`<button class="btn" data-action="close">Cancel</button><button class="btn btn-primary" data-action="settings-save" data-submit>Save settings</button>`);}
document.addEventListener('click',async event=>{
  const authLink=event.target.closest('[data-auth-view]');if(authLink){event.preventDefault();if(authBusy)return;resetToken='';history.replaceState(null,'','#'+authLink.dataset.authView);showAuth(authLink.dataset.authView);return;}
  if (await handleBuyerClick(event)) return;
  const nav=event.target.closest('[data-page]');if(nav){move(nav.dataset.page);return;}
  const order=event.target.closest('[data-order]');if(order){openOrder(order.dataset.order);return;}
  const edit=event.target.closest('[data-edit-confirmation]');if(edit){const o=app.orders.find(x=>x.id===edit.dataset.editConfirmation);openConfirmation(o.id,o.confirmation?.sourceId||'');return;}
  const back=event.target.closest('[data-back-order]');if(back){openOrder(back.dataset.backOrder);return;}
  const sup=event.target.closest('[data-supplier]');if(sup){move('orders',{supplier:sup.dataset.supplier});return;}
  const tab=event.target.closest('[data-filter]');if(tab){filter=tab.dataset.filter;pageIndex=0;render();return;}
  const doc=event.target.closest('[data-use-document]');if(doc){openConfirmation('',doc.dataset.useDocument);return;}
  const deleteDoc=event.target.closest('[data-delete-document]');if(deleteDoc){const id=deleteDoc.dataset.deleteDocument;modal('Delete this document?','This permanently removes the file from your workspace.',`<p class="muted-note">Documents attached to reviewed confirmations cannot be deleted until the source is replaced.</p>`,`<button class="btn" data-action="close">Cancel</button><button class="btn btn-danger" data-delete-confirm="${e(id)}" data-submit>Delete document</button>`);return;}
  const deleteConfirm=event.target.closest('[data-delete-confirm]');if(deleteConfirm){try{await api('/api/documents/'+deleteConfirm.dataset.deleteConfirm,{method:'DELETE'});app.documents=app.documents.filter(d=>d.id!==deleteConfirm.dataset.deleteConfirm);closeOverlay();render();toast('Document deleted.');}catch(error){formError(error.message);}return;}
  const button=event.target.closest('[data-action]');if(!button)return;const a=button.dataset.action;
  if(a==='phone-settings'){openPhoneSettings();return;}
  if(a==='account'){openAccount();return;}
  if(a==='signout'){try{await api('/api/auth/logout',{method:'POST',body:{}});accountChannel?.postMessage('signed-out');location.hash='#sign-in';location.reload();}catch(error){toast(error.message,true);}return;}
  if(a==='menu'){$('#sidebar').classList.toggle('open');return;}
  if(a==='close'){closeOverlay();return;}
  if(a==='reload'){boot();return;}
  if(a==='import'){openImport();return;}
  if(a==='template'){template();return;}
  if(a==='upload'){openUpload();return;}
  if(a==='upload-save'){await uploadSave();return;}
  if(a==='confirmation'){openConfirmation();return;}
  if(a==='confirmation-save'){await saveConfirmation();return;}
  if(a==='extract'){await extractSuggestions();return;}
  if(a==='apply-suggestion'){applySuggestion();return;}
  if(a==='add-schedule'){if(document.querySelectorAll('.schedule-row').length>=20){formError('Up to 20 scheduled deliveries per line.');return;}$('#schedule-rows').insertAdjacentHTML('beforeend',scheduleRow());return;}
  if(a==='remove-schedule'){button.closest('.schedule-row').remove();return;}
  if(a==='settings'){openSettings();return;}
  if(a==='previous'||a==='next'){pageIndex+=a==='next'?1:-1;render();return;}
  if(a==='draft'){draftFollowup();return;}
  if(a==='copy-draft'){try{await navigator.clipboard.writeText(`Subject: ${$('#draft-subject').value}\n\n${$('#draft-body').value}`);toast('Draft copied.');}catch{const textArea=$('#draft-body');textArea.select();toast('Select and copy the draft from the message field.');}return;}
  if(a==='demo'){if(await command('demo')){render();toast('Sample workspace loaded. All records are synthetic.');}return;}
  if(a==='import-save'){if(await command('import',{csv:importCSV,mapping:importMapping,mode:$('#import-mode').value})){closeOverlay();move('orders');toast('Purchase-order lines imported.');}return;}
  if(a==='workflow-save'){const id=activeOrder;const payload={id,status:$('#workflow-status').value,owner:$('#workflow-owner').value,notes:$('#workflow-notes').value,nextAction:$('#workflow-next').value,followUpDate:$('#workflow-date').value};if(await command('update',payload)){render();openOrder(id);toast('Workflow updated.');}return;}
  if(a==='settings-save'){if(!$('#settings-form').reportValidity())return;if(await command('settings',{priceTolerance:$('#setting-price').value,dayTolerance:$('#setting-days').value,quantityTolerance:$('#setting-quantity').value})){closeOverlay();render();toast('Tolerances saved. Discrepancies recalculated.');}return;}
  if(a==='clear-confirm'){modal('Clear all order data?','Imported lines, confirmations, and workflow notes will be removed.',`<div class="info-strip warning">${icon('alert')}<span>This cannot be undone. Source documents and the audit history will remain.</span></div>`,`<button class="btn" data-action="close">Cancel</button><button class="btn btn-danger" data-action="clear-save" data-submit>Clear order data</button>`);return;}
  if(a==='clear-save'){if(await command('clear')){closeOverlay();move('overview');toast('Order data cleared.');}return;}
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'){closeOverlay();$('#sidebar').classList.remove('open');}
  const row=event.target.closest('[data-order]');if(row&&!event.target.matches('input,button,select')&&(event.key==='Enter'||event.key===' ')){event.preventDefault();openOrder(row.dataset.order);}
  if(event.key==='Tab'){const dialog=$('[role="dialog"][aria-modal="true"]');if(!dialog)return;const elements=[...dialog.querySelectorAll('button:not([disabled]),input:not([type=file]),select,textarea,a[href]')].filter(el=>el.offsetParent!==null);if(!elements.length)return;const first=elements[0],last=elements.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}
});
document.addEventListener('submit',event=>{if(event.target.matches('#confirmation-form,#workflow-form,#settings-form'))event.preventDefault();});
window.addEventListener('hashchange',()=>{const next=location.hash.slice(1);if(authMode==='local'&&next.startsWith('reset-password=')){boot();return;}if(!app){if(authMode==='local'&&['sign-in','create-account','forgot-password'].includes(next))showAuth(next);return;}if(pages[next]&&next!==page)move(next);});
page=pages[location.hash.slice(1)]?location.hash.slice(1):'work';
boot();


let tableSort='priority', sortDirection=1, compactTable=false, selectedOrders=new Set(), savedViews=[], workView='all';
const todayISO=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const canWrite=()=>app?.workspace?.role!=='viewer';
const isManager=()=>!app?.workspace?.role||app.workspace.role==='manager';
const namedField=(label,name,value='',type='text',extra='')=>`<div class="field"><label for="field-${name}">${label}</label><input id="field-${name}" name="${name}" type="${type}" value="${e(value)}" ${extra}></div>`;
function preferencesKey(){return 'supplysignal:views:'+ (app.user.id||app.user.email)+':'+(app.workspace?.id||'offline');}
function loadPreferences(){
  selectedOrders.clear();
  try {const p=JSON.parse(localStorage.getItem(preferencesKey())||'{}');compactTable=!!p.compact; savedViews=Array.isArray(p.views)?p.views.filter(v=>v&&typeof v.name==='string').slice(0,20):[];}catch{savedViews=[];}
}
function savePreferences(){try{localStorage.setItem(preferencesKey(),JSON.stringify({compact:compactTable,views:savedViews}));}catch{toast('Browser preferences could not be saved.',true);}}
function applyPermissions(){
  const writes=['import','confirmation','upload','demo','workflow-save','save-import-template'];
  if(!canWrite())document.querySelectorAll(writes.map(v=>`[data-action="${v}"]`).join(',')+', [data-edit-confirmation], [data-use-document], [data-delete-document]').forEach(el=>{el.disabled=true;el.title='Viewer access — ask a buyer or manager to make changes.';});
  if(!isManager())document.querySelectorAll('[data-action="settings-save"],[data-action="clear-confirm"],[data-action="clear-save"],[data-action="demo"]').forEach(el=>{el.disabled=true;});
}
function viewTools(){return `<div class="view-tools"><label>Saved view <select id="saved-view"><option value="">Choose a view</option>${savedViews.map((v,i)=>`<option value="${i}">${e(v.name)}</option>`).join('')}</select></label><button class="btn btn-small" data-action="save-view">Save current view</button><button class="btn btn-small" data-action="density">${compactTable?'Comfortable':'Compact'} rows</button><button class="btn btn-small" data-sort="priority">Priority order</button>${canWrite()?`<span class="selection-count">${selectedOrders.size} selected</span><button class="btn btn-small" data-action="bulk-assign">Assign selected</button>`:''}</div>`;}
function workPage(){
  const views=[['all','All active work'],['mine','Assigned to me'],['overdue','Follow-up overdue'],['unconfirmed','Unconfirmed · due within 7 days'],['waiting','Waiting on supplier']];
  let rows=app.orders.filter(o=>workMatches(o,workView,app.user,todayISO()));
  if(supplier)rows=rows.filter(o=>o.supplier===supplier);
  if(query)rows=rows.filter(o=>[o.po,o.sku,o.supplier,o.owner,o.nextAction].some(v=>String(v||'').toLowerCase().includes(query.toLowerCase())));
  rows=sorted(rows);const pagesCount=Math.max(1,Math.ceil(rows.length/PAGE_SIZE));pageIndex=Math.min(pageIndex,pagesCount-1);
  return heading('My work today','Decide what changed, follow up with suppliers, and keep deliveries moving.')+(app.orders.length?`<div class="work-summary">${views.slice(1).map(([key,label])=>`<button class="card work-stat" data-work-view="${key}"><strong>${app.orders.filter(o=>workMatches(o,key,app.user,todayISO())).length}</strong><span>${label}</span></button>`).join('')}</div><section class="card"><div class="tabs">${views.map(([key,label])=>`<button class="tab${workView===key?' active':''}" data-work-view="${key}">${label}</button>`).join('')}</div><div class="filters"><label class="search-box">${icon('search')}<input id="order-search" aria-label="Search work" placeholder="Search PO, supplier, item or owner…" value="${e(query)}"></label><select id="supplier-filter" aria-label="Filter by supplier"><option value="">All suppliers</option>${suppliers().map(s=>`<option${supplier===s?' selected':''}>${e(s)}</option>`).join('')}</select><span>${rows.length} lines</span></div>${viewTools()}${rows.length?table(rows.slice(pageIndex*PAGE_SIZE,(pageIndex+1)*PAGE_SIZE)):'<div class="empty-state"><h2>No work in this view.</h2><p>Try another view or update your filters.</p></div>'}<div class="card-foot"><span>Follow-up dates use your local calendar date.</span><div><button class="btn btn-small" data-action="previous" ${pageIndex===0?'disabled':''}>Previous</button> ${pageIndex+1} / ${pagesCount} <button class="btn btn-small" data-action="next" ${pageIndex===pagesCount-1?'disabled':''}>Next</button></div></div></section>`:welcome());
}
function receivingPage(){
  const rows=sorted(app.orders),total=rows.filter(o=>receiptSummary(o).outstanding>0).length;
  const pagesCount=Math.max(1,Math.ceil(rows.length/PAGE_SIZE));pageIndex=Math.min(pageIndex,pagesCount-1);
  return heading('Receiving','Record actual deliveries and packing slips against each order line.','')+`<section class="card"><div class="card-head"><h2>${total} lines with outstanding quantities</h2></div><div class="table-wrap"><table><thead><tr><th>PO / supplier</th><th>Item / unit</th><th>Expected</th><th>Received</th><th>Outstanding</th><th>Action</th></tr></thead><tbody>${rows.slice(pageIndex*PAGE_SIZE,(pageIndex+1)*PAGE_SIZE).map(o=>{const r=receiptSummary(o);return `<tr><td><button class="text-button" data-order="${e(o.id)}">${e(o.po)} · ${e(o.line)}</button><div class="secondary-text">${e(o.supplier)}</div></td><td>${e(o.sku)} · ${e(o.unit)}</td><td>${num(o.acceptedCommitment?.quantity??o.quantity)}</td><td>${num(r.received)}</td><td>${num(r.outstanding)}</td><td>${canWrite()&&r.outstanding?`<button class="btn btn-small" data-receipt="${e(o.id)}">Record delivery</button>`:r.complete?'Fully received':'View only'}</td></tr>`;}).join('')}</tbody></table></div><div class="card-foot"><span>Based on accepted quantities, or current PO if no change was accepted.</span><div><button class="btn btn-small" data-action="previous" ${pageIndex===0?'disabled':''}>Previous</button> ${pageIndex+1} / ${pagesCount} <button class="btn btn-small" data-action="next" ${pageIndex===pagesCount-1?'disabled':''}>Next</button></div></div></section>`;
}
function openReceipt(id){const o=app.orders.find(o=>o.id===id),r=receiptSummary(o);modal('Record delivery',`${e(o.po)} · line ${e(o.line)} · ${num(r.outstanding)} ${e(o.unit)} outstanding.`,`<form id="receipt-form" data-id="${e(id)}"><div class="form-grid">${namedField('Received quantity','quantity','','number',`min="0.000001" max="${r.outstanding}" step="any" required`)}${namedField('Arrival date','receivedDate',todayISO(),'date',`max="${todayISO()}" required`)}${namedField('Packing slip / reference','reference','','text','maxlength="120"')}</div><div class="field"><label for="receipt-source">Uploaded packing slip</label><select id="receipt-source" name="sourceId"><option value="">No attachment</option>${app.documents.map(d=>`<option value="${e(d.id)}">${e(d.filename)}</option>`).join('')}</select></div><div class="field"><label for="receipt-notes">Notes</label><textarea id="receipt-notes" name="notes" maxlength="1000"></textarea></div><button class="btn btn-primary" data-submit>Save delivery</button></form>`,`<button class="btn" data-back-order="${e(id)}">Back to order</button>`);}
function openContact(supplier){const c=app.state.contacts?.find(c=>c.supplier===supplier)||{};modal('Supplier contact',e(supplier),`<form id="contact-form" data-supplier="${e(supplier)}">${namedField('Contact name','name',c.name||'','text','maxlength="100"')}${namedField('Email','email',c.email||'','email','maxlength="254"')}${namedField('Phone','phone',c.phone||'','tel','maxlength="50"')}<button class="btn btn-primary" data-submit>Save contact</button></form>`,'<button class="btn" data-action="close">Cancel</button>');}
function supplierPerformance(list){
  const activeReceipts=list.flatMap(o=>(o.receipts||[]).filter(r=>!r.voidedAt).map(r=>({...r,dueDate:r.dueDate||o.requestedDate})));
  const receivedLines=list.filter(o=>(o.receipts||[]).some(r=>!r.voidedAt));
  const complete=receivedLines.filter(o=>receiptSummary(o).complete);
  const onTime=complete.filter(o=>(o.receipts||[]).filter(r=>!r.voidedAt).every(r=>r.receivedDate<=(r.dueDate||o.requestedDate)));
  const periods=[30,60,90].map(days=>{const start=new Date(Date.now()-days*86400000).toISOString().slice(0,10);const receipts=activeReceipts.filter(r=>r.receivedDate>=start);return `${days}d: ${receipts.filter(r=>r.receivedDate<=r.dueDate).length}/${receipts.length} receipt events on time`;});
  return `<div class="supplier-stats"><div><strong>${receivedLines.length}</strong><span>Lines with receipts</span></div><div><strong>${complete.length?Math.round(onTime.length/complete.length*100)+'%':'—'}</strong><span>Completed lines on time (${complete.length})</span></div><div><strong>${list.filter(o=>o.confirmationHistory?.length).length}</strong><span>Lines with revised proposals</span></div></div><p class="muted-note">${periods.join(' · ')}. Compared with the commitment recorded at receipt; partial and outstanding lines are not counted as completed.</p>`;
}
function openTeam(){
  const team=app.team;if(!team)return;
  modal('Team and workspaces','Share this local workspace with other accounts on this Mac.',`<div class="field"><label for="team-workspace">Active workspace</label><select id="team-workspace">${team.workspaces.map(w=>`<option value="${e(w.id)}"${w.id===team.current.id?' selected':''}>${e(w.name)} · ${e(w.role)}</option>`).join('')}</select></div><button class="btn" data-action="switch-workspace">Switch workspace</button><p class="muted-note">Managers approve decisions and manage members. Buyers review orders, record receipts and follow up. Viewers can read and export. Invitations expire after seven days and must be accepted by the named account.</p><div class="table-wrap"><table><thead><tr><th>Member</th><th>Role</th></tr></thead><tbody>${team.members.map(m=>`<tr><td>${e(m.name)}<div class="secondary-text">${e(m.email)}</div></td><td>${isManager()&&!m.owner&&m.id!==app.user.id?`<select data-member-role="${e(m.id)}" aria-label="Role for ${e(m.name)}">${['manager','buyer','viewer','remove'].map(r=>`<option value="${r}"${r===m.role?' selected':''}>${r==='remove'?'Remove access':r}</option>`).join('')}</select>`:e(m.role)+(m.owner?' (owner)':'')}</td></tr>`).join('')}</tbody></table></div>${isManager()?`<div class="divider">INVITE A TEAMMATE</div><form id="invite-form">${namedField('Account email','email','','email','required maxlength="254"')}<div class="field"><label for="invite-role">Role</label><select id="invite-role" name="role"><option value="buyer">Buyer</option><option value="viewer">Viewer</option><option value="manager">Manager</option></select></div><button class="btn" data-submit>Create invitation</button></form><div id="invite-result"></div>${team.invitations.map(i=>`<p>${e(i.email)} · ${e(i.role)} <button class="text-button" data-revoke-invite="${e(i.id)}">Revoke</button></p>`).join('')}`:''}<div class="divider">JOIN A WORKSPACE</div><form id="accept-invite-form">${namedField('Invitation code','token','','text','required minlength="64" maxlength="64" autocomplete="off"')}<button class="btn" data-submit>Accept invitation</button></form><details><summary>Team activity</summary>${team.events.map(v=>`<p>${e(fullDate(v.at))} · ${e(v.actor)} · ${e(v.message)}</p>`).join('')||'<p>No team changes yet.</p>'}</details>`,'<button class="btn" data-action="close">Close</button>',true);
  document.querySelectorAll('[data-member-role]').forEach(el=>el.addEventListener('change',async()=>{try{app.team=await api('/api/team',{method:'POST',body:{action:'member',payload:{id:el.dataset.memberRole,role:el.value}}});openTeam();}catch(error){formError(error.message);}}));
}
async function handleBuyerClick(event){
  const target=event.target;
  const selection=target.closest('[data-select-order]');if(selection){event.stopPropagation();selection.checked?selectedOrders.add(selection.dataset.selectOrder):selectedOrders.delete(selection.dataset.selectOrder);document.querySelectorAll('.selection-count').forEach(el=>el.textContent=selectedOrders.size+' selected');return true;}
  if(target.closest('[data-select-page]')){const checked=target.checked;document.querySelectorAll('[data-select-order]').forEach(el=>{el.checked=checked;checked?selectedOrders.add(el.dataset.selectOrder):selectedOrders.delete(el.dataset.selectOrder);});document.querySelectorAll('.selection-count').forEach(el=>el.textContent=selectedOrders.size+' selected');return true;}
  const sort=target.closest('[data-sort]');if(sort){sortDirection=tableSort===sort.dataset.sort?-sortDirection:1;tableSort=sort.dataset.sort;render();return true;}
  const view=target.closest('[data-work-view]');if(view){workView=view.dataset.workView;pageIndex=0;render();return true;}
  const receipt=target.closest('[data-receipt]');if(receipt){openReceipt(receipt.dataset.receipt);return true;}
  const contact=target.closest('[data-contact]');if(contact){openContact(contact.dataset.contact);return true;}
  const message=target.closest('[data-correspondence]');if(message){openCorrespondence(message.dataset.correspondence);return true;}
  const voidReceipt=target.closest('[data-void-receipt]');if(voidReceipt){modal('Correct receipt','The original receipt remains in history. Record a corrected delivery after voiding.',`<form id="void-receipt-form" data-id="${e(voidReceipt.dataset.line)}" data-receipt="${e(voidReceipt.dataset.voidReceipt)}">${namedField('Correction reason','reason','','text','required maxlength="1000"')}<button class="btn btn-danger" data-submit>Void receipt</button></form>`,'<button class="btn" data-action="close">Cancel</button>');return true;}
  const revoke=target.closest('[data-revoke-invite]');if(revoke){try{app.team=await api('/api/team',{method:'POST',body:{action:'revoke',payload:{id:revoke.dataset.revokeInvite}}});openTeam();}catch(error){formError(error.message);}return true;}
  const action=target.closest('[data-action]')?.dataset.action;
  if(action==='team'){openTeam();return true;}
  if(action==='switch-workspace'){try{await api('/api/team',{method:'POST',body:{action:'switch',payload:{id:$('#team-workspace').value}}});closeOverlay();clearChat();await boot();toast('Workspace switched.');}catch(error){formError(error.message);}return true;}
  if(action==='save-import-template'){if(await command('import-template',{name:$('#template-name').value,mapping:importMapping}))toast('Import mapping saved.');return true;}
  if(action==='density'){compactTable=!compactTable;savePreferences();render();return true;}
  if(action==='bulk-assign'){if(!selectedOrders.size){toast('Select order lines first.',true);return true;}modal('Assign selected lines',`${selectedOrders.size} lines will receive this owner.`,`<form id="bulk-assign-form">${namedField('Owner name or email','owner',app.user.email||'','text','required maxlength="100"')}<button class="btn btn-primary" data-submit>Assign lines</button></form>`,'<button class="btn" data-action="close">Cancel</button>');return true;}
  if(action==='save-view'){modal('Save current view','Saved on this browser for your account and workspace.',`<form id="save-view-form">${namedField('View name','name','','text','required maxlength="60"')}<button class="btn btn-primary">Save view</button></form>`,'<button class="btn" data-action="close">Cancel</button>');return true;}
  return false;
}
document.addEventListener('change',event=>{if(event.target.id==='saved-view'&&event.target.value!==''){const v=savedViews[Number(event.target.value)];if(!v)return;page=['work','orders','exceptions'].includes(v.page)?v.page:'work';workView=v.workView||'all';filter=v.filter||'all';supplier=v.supplier||'';query=v.query||'';tableSort=['priority','po','sku','requestedDate','owner','followUpDate'].includes(v.sort)?v.sort:'priority';sortDirection=v.direction===-1?-1:1;pageIndex=0;history.replaceState(null,'','#'+page);render();}});
document.addEventListener('submit',async event=>{
  const form=event.target;
  const commands={'decision-form':'decision','correspondence-form':'correspondence','receipt-form':'receipt','void-receipt-form':'void-receipt','contact-form':'contact','bulk-assign-form':'bulk-assign'};
  if(!commands[form.id]&&!['save-view-form','invite-form','accept-invite-form'].includes(form.id))return;
  event.preventDefault();if(!form.reportValidity()||busy)return;
  const payload=Object.fromEntries(new FormData(form));if(form.dataset.id)payload.id=form.dataset.id;
  if(form.id==='save-view-form'){savedViews=savedViews.filter(v=>v.name!==payload.name).slice(-19);savedViews.push({name:payload.name,page,workView,filter,supplier,query,sort:tableSort,direction:sortDirection});savePreferences();closeOverlay();render();return;}
  if(['invite-form','accept-invite-form'].includes(form.id)){
    busy=true;setBusy(true);
    try{const result=await api('/api/team',{method:'POST',body:{action:form.id==='invite-form'?'invite':'accept',payload}});app.team=result;if(result.token){$('#invite-result').innerHTML=`<p>Share this code privately with ${e(payload.email)}. No email was sent.</p><textarea readonly aria-label="Invitation code">${e(result.token)}</textarea>`;}else{closeOverlay();clearChat();await boot();toast('Joined workspace.');}}catch(error){formError(error.message);}finally{busy=false;setBusy(false);}return;
  }
  if(form.id==='contact-form')payload.supplier=form.dataset.supplier;
  if(form.id==='void-receipt-form')payload.receiptId=form.dataset.receipt;
  if(form.id==='bulk-assign-form')payload.ids=[...selectedOrders];
  if(await command(commands[form.id],payload)){if(form.id==='bulk-assign-form')selectedOrders.clear();closeOverlay();render();if(payload.id)openOrder(payload.id);toast('Saved to workspace history.');}
});

// Downloads and source links keep the workspace that was visible when clicked.
document.addEventListener('click', event => {
  const link = event.target.closest('a[href]');
  if (!link || !app?.workspace?.id) return;
  const url = new URL(link.href, location.href);
  if (url.origin === location.origin && (url.pathname === '/api/export' || url.pathname.startsWith('/api/documents/'))) { url.searchParams.set('workspace', app.workspace.id); link.href = url.href; }
}, true);
