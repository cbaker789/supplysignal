import { parseCSV, normalizeOrder } from '/core.js';
const $ = (s, root = document) => root.querySelector(s);
const e = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const money = (n, c = 'USD', compact = false) => { try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: c, maximumFractionDigits: compact ? 0 : 2 }).format(n); } catch { return `${c} ${Number(n).toFixed(2)}`; } };
const num = n => Number(n).toLocaleString('en-US');
const fmtDate = s => s ? new Date(s + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : 'Not provided';
const fullDate = s => new Date(s).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const statusLabel = s => ({ open: 'Open', in_review: 'In review', resolved: 'Resolved' }[s] || s);
const suppliers = () => [...new Set(app.orders.map(o => o.supplier))].sort();
const supplierColor = name => ['','amber','violet','teal'][Math.max(0, suppliers().indexOf(name)) % 4];
const initials = name => name.split(' ').map(w => w[0]).slice(0,2).join('').toUpperCase();
const avatar = name => `<span class="supplier-avatar ${supplierColor(name)}">${e(initials(name))}</span>`;
let app = null, page = 'overview', filter = 'all', query = '', supplier = '', pageIndex = 0, activeOrder = '', busy = false, importCSV = '', chosenFile = null, selectedDocument = null, extracted = null, priorFocus = null;
const PAGE_SIZE = 12;
const pages = { overview: ['Overview','grid'], assistant: ['AI assistant','spark'], exceptions: ['Exceptions','alert'], orders: ['Purchase orders','box'], documents: ['Documents','file'], suppliers: ['Suppliers','building'], audit: ['Audit log','clock'] };
let authMode = '', resetToken = '', authBusy = false;
const accountChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('supplysignal-accounts') : null;
if (accountChannel) accountChannel.onmessage = () => { if (authMode === 'local') location.reload(); };
window.addEventListener('pageshow', event => { if (event.persisted && authMode === 'local') location.reload(); });
async function api(path, options = {}) {
  const { method = 'GET', body, form } = options;
  const response = await fetch(path, { method, credentials: 'same-origin', headers: { ...(method !== 'GET' ? { 'x-supplysignal': '1' } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : form ? { body: form } : {}) });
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
  $('#workspace-name').textContent = app.capabilities.offline ? 'Demo workspace' : `${name.split(' ')[0]}'s workspace`;
  document.querySelectorAll('[data-user-initials]').forEach(el => { el.textContent = initials(name); });
  $('#account-button').hidden = !app.capabilities.accounts;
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
      history.replaceState(null, '', '#overview'); page = 'overview'; await boot(); accountChannel?.postMessage('signed-in');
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
function setBusy(value) { document.querySelectorAll('[data-submit]').forEach(b => { b.disabled = value; }); }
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
  const renderers = { assistant: assistantPage, overview: overview, orders: orderPage, exceptions: orderPage, documents: documentPage, suppliers: supplierPage, audit: auditPage };
  $('#main').innerHTML = renderers[page]();
  bindSearch();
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
  const data = [ ['Open exceptions', open.length, 'alert', 'alert', `<span class="tiny-dot"></span><span class="emphasis">${critical} critical</span><span>require attention</span>`], ['Order value flagged', flaggedValue, 'trend','green', `${currencies.length > 1 ? 'See each currency in purchase orders' : 'Original value of open flagged lines'}`], ['Awaiting confirmation', awaiting, 'clock','', `${awaiting ? 'Supplier response still needed' : 'All order lines accounted for'}`], ['Suppliers monitored', suppliers().length, 'building','', `${app.orders.length} active purchase-order lines`] ];
  return `<div class="metrics">${data.map(([label,val,img,cls,meta]) => `<div class="metric"><div class="metric-top"><span>${label}</span><span class="metric-icon ${cls}">${icon(img)}</span></div><div class="metric-value">${val}</div><div class="metric-meta">${meta}</div></div>`).join('')}</div>`;
}
function welcome() { return `<div class="card empty-state"><div class="empty-icon">${icon('box')}</div><h2>Your purchasing workspace starts here.</h2><p>Import open purchase orders, add supplier confirmations, and turn changes in quantity, price, or delivery into a clear action list.</p><div class="empty-actions"><button class="btn btn-primary" data-action="demo" data-submit>${icon('spark')}Explore sample workspace</button><button class="btn" data-action="import">${icon('upload')}Import your orders</button></div><p class="muted-note">The sample contains synthetic records for an industrial distributor.</p></div>`; }
function overview() {
  const title = heading('A clearer signal. Fewer surprises.', 'See what changed, understand the impact, and keep your orders moving.');
  if (!app.orders.length) return title + welcome();
  const attention = sorted(app.orders.filter(o => o.analysis.issues.length && o.status !== 'resolved')).slice(0,5);
  return title + metrics() + `<section class="card"><div class="card-head"><div><h2>Needs your attention <span class="pill-count">${app.orders.filter(o => o.analysis.issues.length && o.status !== 'resolved').length}</span></h2><p>Supplier changes, prioritized for review.</p></div><button class="btn btn-small" data-page="exceptions">${icon('filter')}View all exceptions</button></div>${attention.length ? table(attention) : '<div class="empty-state"><h2>You’re all caught up.</h2><p>There are no unresolved discrepancies in reviewed confirmations.</p></div>'}<div class="card-foot"><span>Compared against your purchase-order commitments</span><span>Updated ${new Date().toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})}</span></div></section><div class="lower-grid">${mixCard()}${supplierPulse()}${activityCard()}</div>`;
}
function sorted(list) { const rank = { critical:0, high:1, medium:2, awaiting:3, clear:4 }; return [...list].sort((a,b) => rank[a.analysis.severity] - rank[b.analysis.severity] || a.requestedDate.localeCompare(b.requestedDate)); }
function table(list, all = false) {
  return `<div class="table-wrap"><table><thead><tr><th>Purchase order / supplier</th><th>Item</th><th>Delivery commitment</th><th>${all ? 'Workflow / exceptions' : 'What changed'}</th><th>${all ? 'Order value' : 'Priority'}</th><th><span class="visually-hidden">Review</span></th></tr></thead><tbody>${list.map(o => `<tr class="row-link" data-order="${e(o.id)}" tabindex="0" role="button" aria-label="Review ${e(o.po)}, ${e(o.sku)}"><td><div class="order-cell">${avatar(o.supplier)}<div><div class="primary-text mono">${e(o.po)} <span class="secondary-text">· ${e(o.line)}</span></div><div class="secondary-text">${e(o.supplier)}</div></div></div></td><td><div class="primary-text mono">${e(o.sku)}</div><div class="secondary-text">${num(o.quantity)} ${e(o.unit)}</div></td><td><div class="commitment">${o.confirmation?.deliveryDate && o.confirmation.deliveryDate !== o.requestedDate ? `<span class="old">${fmtDate(o.requestedDate)}</span><span class="${o.analysis.daysLate > 0 ? 'late' : ''}">${fmtDate(o.confirmation.deliveryDate)}</span>` : fmtDate(o.requestedDate)}</div>${!o.confirmation ? '<div class="secondary-text">Requested · unconfirmed</div>' : !o.confirmation.deliveryDate ? '<div class="secondary-text">Delivery date needed</div>' : ''}</td><td><div class="badges">${all && o.status !== 'open' ? `<span class="badge ${o.status}">${statusLabel(o.status)}</span>` : ''}${o.analysis.issues.length ? o.analysis.issues.map(i => `<span class="badge ${i.type}">${e(i.label)}</span>`).join('') : `<span class="badge ${o.confirmation ? 'clear' : 'awaiting'}">${o.confirmation ? 'Matches PO' : 'Awaiting confirmation'}</span>`}</div></td><td>${all ? `<span class="primary-text">${money(o.quantity*o.price,o.currency,true)}</span>` : `<span class="priority ${o.analysis.severity}">${o.analysis.severity[0].toUpperCase() + o.analysis.severity.slice(1)}</span>`}</td><td class="row-chevron">${icon('chevron')}</td></tr>`).join('')}</tbody></table></div>`;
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
  return heading(isException ? 'Exceptions, in focus.' : 'Every order. Every commitment.', isException ? 'Review the changes that need a decision, with the evidence beside them.' : 'Your purchase orders and the latest supplier commitments, side by side.') + (app.orders.length ? `<section class="card"><div class="card-head"><h2>${isException?'Exception queue':'Purchase-order lines'}</h2><a class="btn btn-small" href="/api/export" download>${icon('download')}Export CSV</a></div><div class="tabs">${[[ 'all',isException?'Open exceptions':'All orders'],['critical','Critical'],['in_review','In review'],...(!isException?[['awaiting','Awaiting']]:[]),['resolved','Resolved']].map(([id,label])=>`<button class="tab${filter===id?' active':''}" data-filter="${id}">${label}</button>`).join('')}</div><div class="filters"><label class="search-box">${icon('search')}<input id="order-search" aria-label="Search purchase orders" placeholder="Search PO, supplier, or item…" value="${e(query)}"></label><select id="supplier-filter" aria-label="Filter by supplier"><option value="">All suppliers</option>${suppliers().map(s=>`<option ${supplier===s?'selected':''}>${e(s)}</option>`).join('')}</select><span class="muted-note">${rows.length} matching lines</span></div><div id="order-results">${rows.length?table(rows.slice(pageIndex*PAGE_SIZE,(pageIndex+1)*PAGE_SIZE),true):'<div class="empty-state"><h2>No matching order lines.</h2><p>Try a different filter or search term.</p></div>'}</div><div class="card-foot"><span>${rows.length ? `${pageIndex*PAGE_SIZE+1}–${Math.min((pageIndex+1)*PAGE_SIZE,rows.length)} of ${rows.length} lines` : 'No results'}</span><div class="pagination"><button class="btn btn-small" data-action="previous" ${pageIndex===0?'disabled':''}>Previous</button><span class="page-number">${pageIndex+1} / ${max}</span><button class="btn btn-small" data-action="next" ${pageIndex>=max-1?'disabled':''}>Next</button></div></div></section>` : welcome());
}
function bindSearch() {
  const search = $('#order-search'); if (search) search.addEventListener('input',event=>{query=event.target.value;pageIndex=0;const pos=search.selectionStart;$('#main').innerHTML=orderPage();bindSearch();const next=$('#order-search');next.focus();next.setSelectionRange(pos,pos);});
  $('#supplier-filter')?.addEventListener('change',event=>{supplier=event.target.value;pageIndex=0;render();});
}
function documentPage() {
  return heading('The evidence behind every change.', 'Keep supplier confirmations connected to the commitments you review.', `<div class="heading-actions"><button class="btn btn-primary" data-action="upload">${icon('upload')}Upload document</button></div>`, 'Source documents') + `<div class="info-strip${app.capabilities.extraction?'':' warning'}">${icon(app.capabilities.extraction?'spark':'file')}<span>${app.capabilities.extraction?'AI extraction is connected. Extracted values remain suggestions until you review and save them.':'AI extraction is not connected. Store PDFs, images, and email files here, then review and enter confirmation details manually.'}</span></div>` + (app.documents.length ? `<div class="document-grid">${app.documents.map(d=>`<article class="card document-card"><div class="document-top"><span class="document-type">${e(d.filename.split('.').at(-1).toUpperCase())}</span><button class="icon-button" data-delete-document="${e(d.id)}" aria-label="Delete ${e(d.filename)}">${icon('close')}</button></div><h3>${e(d.filename)}</h3><p>${(d.size/1024).toFixed(0)} KB · ${e(fullDate(d.created_at || new Date().toISOString()))}</p><div class="document-actions"><a class="btn btn-small" href="/api/documents/${e(d.id)}" target="_blank" rel="noopener">View source</a><button class="btn btn-small" data-use-document="${e(d.id)}">Review confirmation</button></div></article>`).join('')}</div>` : `<div class="card empty-state"><div class="empty-icon">${icon('file')}</div><h2>Keep the source close.</h2><p>Upload supplier confirmations as PDF, JPG, PNG, TXT, or EML files. Each document stays private to this workspace.</p><button class="btn btn-primary" data-action="upload">${icon('upload')}Upload your first document</button></div>`);
}
function supplierPage() {
  return heading('A closer look at your suppliers.', 'Current confirmation coverage and discrepancies across your imported orders.', '', 'Supplier visibility') + (suppliers().length ? `<div class="supplier-cards">${suppliers().map(s=>{const list=app.orders.filter(o=>o.supplier===s), confirmed=list.filter(o=>o.confirmation), open=list.filter(o=>o.status!=='resolved'&&o.analysis.issues.length), delayed=list.filter(o=>o.analysis.issues.some(i=>i.type==='delay'));return `<article class="card supplier-card"><div class="supplier-card-head">${avatar(s)}<div><h3>${e(s)}</h3><p>${new Set(list.map(o=>o.po)).size} purchase orders in this workspace</p></div></div><div class="supplier-stats"><div><strong>${confirmed.length}/${list.length}</strong><span>Lines confirmed</span></div><div><strong>${open.length}</strong><span>Open exceptions</span></div><div><strong>${delayed.length}</strong><span>Delayed commitments</span></div></div><p class="muted-note">Based on current supplier commitments. Actual delivery performance is not tracked in this version.</p><button class="btn btn-small" data-supplier="${e(s)}">Review supplier orders</button></article>`;}).join('')}</div>` : welcome());
}
function auditPage() {
  return heading('A clear record of every decision.', 'Imports, reviewed confirmations, workflow changes, and tolerance updates.', '', 'Workspace activity') + `<section class="card"><div class="card-head"><h2>Audit history</h2><span class="muted-note">Latest ${app.state.audit.length} events · retains up to 1,000</span></div>${app.state.audit.length ? `<div class="table-wrap"><table class="audit-table"><thead><tr><th>When</th><th>Activity</th><th>Reference</th><th>Actor</th></tr></thead><tbody>${app.state.audit.map(a=>`<tr><td>${e(fullDate(a.at))}</td><td>${e(a.message)}</td><td>${e(a.subject)}</td><td>${e(a.actor)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state"><h2>Your decisions will appear here.</h2><p>Start by importing purchase orders or loading the sample workspace.</p></div>'}</section>`;
}
function closeOverlay() { $('#overlay-root').replaceChildren(); activeOrder=''; if(priorFocus?.isConnected) priorFocus.focus(); }
function modal(title, subtitle, content, footer, wide = false) {
  priorFocus=document.activeElement;
  $('#overlay-root').innerHTML=`<div class="modal-backdrop"><section class="modal${wide?' wide':''}" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-header"><div><h2 id="modal-title">${title}</h2><p>${subtitle}</p></div><button class="icon-button" data-action="close" aria-label="Close dialog">${icon('close')}</button></div><div class="modal-body"><div id="form-error"></div>${content}</div><div class="modal-footer">${footer}</div></section></div>`;
  requestAnimationFrame(()=>$('.modal input:not([type=file]),.modal select,.modal button')?.focus());
}
function openImport() {
  importCSV='';chosenFile=null;
  modal('Import purchase orders','Start with a CSV export of your open purchase-order lines.',`<label class="dropzone" id="import-drop">${icon('upload')}<strong>Choose a CSV file or drop it here</strong><small>Up to 2,000 lines · 1 MB maximum</small><input id="csv-file" type="file" accept=".csv,text/csv"></label><div id="import-preview"></div><div class="info-strip">${icon('file')}<span>Required columns: <strong>po_number, line, supplier, sku, quantity, unit_price, delivery_date</strong>. Optional: description, currency, unit, owner. Dates use YYYY-MM-DD.</span></div><button class="text-button" data-action="template">Download CSV template</button><p class="muted-note">Existing PO lines are protected. Duplicate PO-number/line combinations are rejected rather than overwritten.</p>`,`<button class="btn" data-action="close">Cancel</button><button class="btn btn-primary" data-action="import-save" data-submit disabled>Import order lines</button>`);
  bindDrop($('#import-drop'),handleCSV);
  $('#csv-file').addEventListener('change',event=>handleCSV(event.target.files[0]));
}
async function handleCSV(file) {
  if(!file) return;
  try {
    if(file.size>1e6) throw new Error('Choose a CSV file smaller than 1 MB.');
    importCSV=await file.text();const rows=parseCSV(importCSV), normalized=rows.map(normalizeOrder);
    const ids=new Set();for(const o of normalized){if(ids.has(o.id)||app.orders.some(x=>x.id===o.id))throw new Error(`Duplicate PO line: ${o.po}, line ${o.line}.`);ids.add(o.id);}
    $('#form-error').replaceChildren();$('#import-preview').innerHTML=`<div class="file-chosen">${icon('check')}<span>${e(file.name)} · ${rows.length} order lines ready</span></div><div class="preview-table"><table><thead><tr><th>PO / line</th><th>Supplier</th><th>SKU</th><th>Quantity</th></tr></thead><tbody>${normalized.slice(0,5).map(o=>`<tr><td>${e(o.po)} / ${e(o.line)}</td><td>${e(o.supplier)}</td><td>${e(o.sku)}</td><td>${num(o.quantity)}</td></tr>`).join('')}</tbody></table></div><p class="muted-note">Previewing the first ${Math.min(5,rows.length)} lines.</p>`;
    $('[data-action="import-save"]').disabled=false;
  } catch(error){importCSV='';$('[data-action="import-save"]').disabled=true;formError(error.message);}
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
function openOrder(id){const o=app.orders.find(o=>o.id===id);if(!o)return;activeOrder=id;priorFocus=document.activeElement;const c=o.confirmation;$('#overlay-root').innerHTML=`<div class="drawer-backdrop"><section class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title"><div class="drawer-header"><div><div class="eyebrow">Purchase-order review</div><h2 id="drawer-title">${e(o.po)} <span class="secondary-text">· line ${e(o.line)}</span></h2><p>${e(o.supplier)} · ${e(o.sku)}</p></div><button class="icon-button" data-action="close" aria-label="Close order review">${icon('close')}</button></div><div class="drawer-body"><div class="drawer-section"><div class="section-label">${e(o.description||'Order-line summary')}</div>${o.analysis.issues.length?o.analysis.issues.map(i=>`<div class="issue-item">${icon('alert')}<div><strong>${e(i.label)}</strong><p>${e(i.detail)}</p></div></div>`).join(''):`<div class="info-strip">${icon(c?'check':'clock')}<span>${c?'This confirmation matches your purchase order within the current tolerances.':'This order line is awaiting a reviewed supplier confirmation.'}</span></div>`}</div><div class="drawer-section"><div class="section-label">Original vs. confirmed</div><div class="comparison"><table><thead><tr><th>Field</th><th>Purchase order</th><th>Supplier confirmed</th></tr></thead><tbody>${[['Quantity',num(o.quantity),c?num(c.quantity):'—',c&&o.quantity!==c.quantity],['Unit',o.unit,c?.unit||'—',c&&o.unit!==c.unit],['Unit price',money(o.price,o.currency),c?money(c.price,c.currency):'—',c&&(o.price!==c.price||o.currency!==c.currency)],['Delivery date',fmtDate(o.requestedDate),c?fmtDate(c.deliveryDate):'—',c&&o.requestedDate!==c.deliveryDate]].map(([label,a,b,changed])=>`<tr><td>${label}</td><td>${e(a)}</td><td class="${changed?'changed':''}">${e(b)}</td></tr>`).join('')}</tbody></table></div>${c?.schedule.length?`<p class="muted-note">Split deliveries: ${c.schedule.map(s=>`${num(s.quantity)} ${e(c.unit)} on ${fmtDate(s.deliveryDate)}`).join(' · ')}</p>`:''}<div class="source-actions"><button class="btn btn-small" data-edit-confirmation="${e(id)}">${icon('file')}${c?'Edit confirmation':'Add confirmation'}</button>${o.analysis.issues.length?`<button class="btn btn-small" data-action="draft">${icon('mail')}Draft follow-up</button>`:''}</div></div>${c?`<div class="drawer-section"><div class="section-label">Source evidence</div><div class="source-card"><strong>${e(c.sourceName)}</strong><p>${o.confirmation.sourceName.includes('confirmation_')&&app.state.demo?'Synthetic example · no actual supplier document was uploaded.':'Reviewed '+e(fullDate(c.verifiedAt))}</p>${c.sourceText?`<div class="source-text">${e(c.sourceText)}</div>`:''}${c.sourceId?`<div class="source-actions"><a class="btn btn-small" href="/api/documents/${e(c.sourceId)}" target="_blank" rel="noopener">Open original document</a></div>`:''}</div></div>`:''}<div class="drawer-section"><div class="section-label">Resolution workflow</div><div id="form-error"></div><form id="workflow-form"><div class="form-grid"><div class="field"><label for="workflow-status">Status</label><select id="workflow-status">${['open','in_review','resolved'].map(s=>`<option value="${s}"${o.status===s?' selected':''}>${statusLabel(s)}</option>`).join('')}</select></div>${field('Assigned to','workflow-owner',o.owner,'text','maxlength="100"')}</div><div class="field"><label for="workflow-notes">Internal notes</label><textarea id="workflow-notes" maxlength="3000" placeholder="Add the decision, next step, or supplier response…">${e(o.notes)}</textarea></div><button class="btn btn-primary" data-action="workflow-save" data-submit type="button">${icon('check')}Save workflow</button></form></div></div></section></div>`;requestAnimationFrame(()=>$('.drawer button')?.focus());}
function draftFollowup(){const o=app.orders.find(o=>o.id===activeOrder);if(!o)return;const subject=`Confirmation review: ${o.po} / ${o.sku}`;const draft=`Hello ${o.supplier} team,\n\nWe reviewed your confirmation for ${o.po}, line ${o.line} (${o.sku}), and identified the following changes:\n\n${o.analysis.issues.map(i=>`• ${i.label}: ${i.detail}`).join('\n')}\n\nOur original order calls for ${num(o.quantity)} ${o.unit} at ${money(o.price,o.currency)} per ${o.unit}, with delivery on ${o.requestedDate}.\n\nPlease confirm whether you can meet the original commitment, or share the best available quantities, delivery schedule, and pricing for our review.\n\nThank you,\n${o.owner||'Purchasing team'}`;modal('Supplier follow-up draft','Review the wording before sharing it with your supplier. This app does not send email.',`<div class="field"><label for="draft-subject">Subject</label><input id="draft-subject" value="${e(subject)}"></div><div class="field"><label for="draft-body">Message</label><textarea id="draft-body" rows="14">${e(draft)}</textarea></div>`,`<button class="btn" data-back-order="${e(o.id)}">Back to order</button><button class="btn btn-primary" data-action="copy-draft">Copy draft</button>`);}
function openSettings(){modal('Workspace settings','Set the tolerances used to flag supplier changes.',`<form id="settings-form"><div class="form-grid">${field('Price increase tolerance (%)','setting-price',app.state.settings.priceTolerance,'number','min="0" max="100" step="0.1" required')}${field('Delivery delay tolerance (days)','setting-days',app.state.settings.dayTolerance,'number','min="0" max="365" step="1" required')}${field('Quantity difference tolerance (units)','setting-quantity',app.state.settings.quantityTolerance,'number','min="0" step="any" required')}</div><p class="muted-note">Flags appear when a difference exceeds the tolerance. Unit and currency mismatches always require review. Price decreases are not flagged.</p><div class="divider">WORKSPACE DATA</div><p class="muted-note">Clearing orders removes imported lines, confirmations, and workflow notes. Uploaded documents and the audit history remain.</p><button type="button" class="btn btn-danger btn-small" data-action="clear-confirm">Clear order data</button></form>`,`<button class="btn" data-action="close">Cancel</button><button class="btn btn-primary" data-action="settings-save" data-submit>Save settings</button>`);}
document.addEventListener('click',async event=>{
  const authLink=event.target.closest('[data-auth-view]');if(authLink){event.preventDefault();if(authBusy)return;resetToken='';history.replaceState(null,'','#'+authLink.dataset.authView);showAuth(authLink.dataset.authView);return;}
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
  if(a==='import-save'){if(await command('import',{csv:importCSV})){closeOverlay();move('orders');toast('Purchase-order lines imported.');}return;}
  if(a==='workflow-save'){const id=activeOrder;const payload={id,status:$('#workflow-status').value,owner:$('#workflow-owner').value,notes:$('#workflow-notes').value};if(await command('update',payload)){render();openOrder(id);toast('Workflow updated.');}return;}
  if(a==='settings-save'){if(!$('#settings-form').reportValidity())return;if(await command('settings',{priceTolerance:$('#setting-price').value,dayTolerance:$('#setting-days').value,quantityTolerance:$('#setting-quantity').value})){closeOverlay();render();toast('Tolerances saved. Discrepancies recalculated.');}return;}
  if(a==='clear-confirm'){modal('Clear all order data?','Imported lines, confirmations, and workflow notes will be removed.',`<div class="info-strip warning">${icon('alert')}<span>This cannot be undone. Source documents and the audit history will remain.</span></div>`,`<button class="btn" data-action="close">Cancel</button><button class="btn btn-danger" data-action="clear-save" data-submit>Clear order data</button>`);return;}
  if(a==='clear-save'){if(await command('clear')){closeOverlay();move('overview');toast('Order data cleared.');}return;}
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'){closeOverlay();$('#sidebar').classList.remove('open');}
  const row=event.target.closest('[data-order]');if(row&&(event.key==='Enter'||event.key===' ')){event.preventDefault();openOrder(row.dataset.order);}
  if(event.key==='Tab'){const dialog=$('[role="dialog"]');if(!dialog)return;const elements=[...dialog.querySelectorAll('button:not([disabled]),input:not([type=file]),select,textarea,a[href]')].filter(el=>el.offsetParent!==null);if(!elements.length)return;const first=elements[0],last=elements.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}
});
document.addEventListener('submit',event=>{if(event.target.matches('#confirmation-form,#workflow-form,#settings-form'))event.preventDefault();});
window.addEventListener('hashchange',()=>{const next=location.hash.slice(1);if(authMode==='local'&&next.startsWith('reset-password=')){boot();return;}if(!app){if(authMode==='local'&&['sign-in','create-account','forgot-password'].includes(next))showAuth(next);return;}if(pages[next]&&next!==page)move(next);});
page=pages[location.hash.slice(1)]?location.hash.slice(1):'overview';
boot();
