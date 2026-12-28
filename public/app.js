const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const toast = document.querySelector('#toast');
const state = { session: null, cases: [], current: null, page: 'inbox', filter: 'all', search: '', tab: 'facts', working: '', examples: [] };
const statuses = {
  new: ['New', 'blue'], review: ['Assistant review', 'blue'], waiting: ['Needs information', 'orange'],
  ready: ['Ready for underwriting', 'green'], referred: ['Awaiting authority', 'orange'],
  quoted: ['Quote recorded', 'green'], declined: ['Declined', 'rose'],
};
const values = { insured: 'Named insured', industry: 'Business activity', state: 'Operating state', building: 'Building type', tiv: 'Total insured value', claims: 'Claims history' };
const actionName = { quote: 'Quote', decline: 'Decline', refer: 'Refer', review: 'Request information' };
const navItems = [['inbox', '▤', 'Submission queue'], ['review', '◇', 'Underwriting review'], ['decisions', '◷', 'Decision history'], ['samples', '▣', 'Sample packets'], ['guide', '▥', 'Appetite guide']];
const asMoney = value => Number.isFinite(value) ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value) : '—';
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const ico = symbol => '<span class="icon" aria-hidden="true">' + esc(symbol) + '</span>';
const pill = (text, color, dot = false) => '<span class="pill ' + esc(color) + '">' + (dot ? '<i class="dot" aria-hidden="true"></i>' : '') + esc(text) + '</span>';
const statusPill = status => pill(...(statuses[status] ?? ['Unknown', '']), true);
const coverage = item => item.coverages.map(code => code === 'property' ? 'Property' : 'GL').join(' + ');
const initials = text => text.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
const url = c => '/api/cases/' + encodeURIComponent(c.id);
const assistant = () => state.session?.role === 'assistant';
const br = '<span class="stage-separator" aria-hidden="true">/</span>';
let toastTimer;
let inferenceWorker;

function clickButton(label, action, options = {}) {
  const { style = '', data = {}, disabled = false, icon = '' } = options;
  const attrs = Object.entries(data).map(([key, value]) => ' data-' + key + '="' + esc(value) + '"').join('');
  return '<button type="button" class="button ' + esc(style) + '" data-action="' + esc(action) + '"' + attrs + (disabled ? ' disabled' : '') + '>'
    + (icon ? ico(icon) : '') + esc(label) + '</button>';
}

function notify(message, error = false) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.toggle('error', error);
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, error ? 8500 : 4300);
}

async function request(path, body) {
  const multipart = body instanceof FormData;
  const response = await fetch(path, body !== undefined ? {
    method: 'POST',
    headers: multipart ? {} : { 'Content-Type': 'application/json' },
    body: multipart ? body : JSON.stringify(body),
  } : undefined);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'The request could not be completed.');
  return data;
}

async function reloadCases() { state.cases = await request('/api/cases'); }

function brand() {
  return '<div class="brand"><div class="mark" aria-hidden="true">T</div><div><div class="brand-name">Tarnfield</div><div class="brand-sub">Commercial Insurance</div></div></div>';
}

function shell(content) {
  const active = state.current ? (state.page === 'review' ? 'review' : 'inbox') : state.page;
  const links = navItems.map(([id, symbol, label]) => '<button data-action="nav" data-page="' + id + '" type="button"' + (active === id ? ' aria-current="page"' : '') + '>' + ico(symbol) + esc(label) + '</button>').join('');
  const live = state.session.model;
  const roles = [['assistant', 'Assistant · Nora Bennett'], ['underwriter', 'Underwriter · Jamie Chen']];
  return '<div class="shell"><aside class="sidebar">' + brand()
    + '<nav class="nav" aria-label="Workbench"><div class="nav-label">Workbench</div>' + links + '</nav>'
    + '<div class="nav-bottom"><div class="connection"><i class="dot' + (live ? ' on' : '') + '" aria-hidden="true"></i>'
    + (live?.mode === 'browser' ? 'On-device model' : live ? 'Model configured' : 'Model connection required') + '</div></div></aside>'
    + '<div class="main-column"><header class="topbar"><span class="breadcrumb">Commercial underwriting</span>'
    + '<div class="role-control"><span class="role-avatar" aria-hidden="true">' + initials(state.session.actor.name) + '</span>'
    + '<label><span>Demo role</span><select id="role" aria-label="Demo role"' + (state.working ? ' disabled' : '') + '>'
    + roles.map(([role, label]) => '<option value="' + role + '"' + (state.session.role === role ? ' selected' : '') + '>' + label + '</option>').join('')
    + '</select></label></div></header><main id="main" class="workspace">' + content + '</main></div></div>';
}

function timeAgo(date) {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(date)) / 60_000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return minutes + ' min ago';
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h ' + (minutes % 60 || '') + (minutes % 60 ? 'm ago' : 'ago');
  return Math.floor(minutes / 1440) + 'd ago';
}

function timestamp(date) {
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(date));
}

function metric(label, number, symbol, tone = '') {
  return '<article class="card"><div class="metric-label">' + esc(label) + '<span class="icon metric-icon ' + tone + '" aria-hidden="true">' + esc(symbol) + '</span></div><strong class="metric-value tabular">' + number + '</strong></article>';
}

function tableList(cases) {
  const items = cases.filter(c => [c.id, c.label, c.broker, coverage(c)].join(' ').toLowerCase().includes(state.search.toLowerCase()));
  if (!items.length) return '<div class="empty"><b>No submissions match</b>Change the filter or return to the submission queue.</div>';
  return '<div class="table-wrap"><table><thead><tr><th>Insured / Broker</th><th>Coverage</th><th>Status</th><th>Insured value</th><th>Received</th><th>Files</th></tr></thead><tbody>'
    + items.map(item => '<tr><td><div class="main-cell"><span class="company-icon" aria-hidden="true">' + esc(initials(item.label)) + '</span><div>'
      + '<button class="text-button case-name" data-action="case" data-id="' + esc(item.id) + '">' + esc(item.label) + '</button>'
      + '<div class="case-meta">' + esc(item.id) + ' · ' + esc(item.broker) + '</div></div></div></td>'
      + '<td>' + esc(coverage(item)) + '</td><td>' + statusPill(item.status) + '</td><td class="tabular">' + asMoney(item.tiv) + '</td>'
      + '<td class="muted">' + esc(timeAgo(item.createdAt)) + '</td><td class="tabular">' + item.files + '</td></tr>').join('')
    + '</tbody></table></div><div class="case-footer">' + items.length + (items.length === 1 ? ' submission' : ' submissions') + '</div>';
}

function queue() {
  const counts = state.cases.reduce((result, item) => ({ ...result, [item.status]: (result[item.status] || 0) + 1 }), {});
  const review = state.page === 'review';
  const decided = state.page === 'decisions';
  const filters = [['all', 'All submissions'], ['new', 'New'], ['waiting', 'Needs information'], ['ready', 'Ready for underwriting']];
  const visible = state.cases.filter(c => review ? ['review', 'waiting', 'ready', 'referred'].includes(c.status) : decided ? ['quoted', 'declined', 'referred'].includes(c.status) : state.filter === 'all' || c.status === state.filter);
  const label = review ? 'Underwriting review' : decided ? 'Decision history' : 'Submission queue';
  const help = review ? 'Inspect prepared cases and their readiness for an underwriting decision.'
    : decided ? 'Find recorded outcomes and reconstruct the evidence behind each decision.'
    : 'Review broker packets and prepare submissions for underwriting.';
  return '<section class="page-head"><div><h1>' + label + '</h1><p>' + help + '</p></div>'
    + (assistant() && !review && !decided ? clickButton('New submission', 'new', { style: 'primary', icon: '+' }) : '') + '</section>'
    + (state.page === 'inbox' ? '<section class="cards" aria-label="Queue totals">'
      + metric('Total submissions', state.cases.length, '▤') + metric('New submissions', counts.new || 0, '⊞')
      + metric('Needs information', counts.waiting || 0, '◷', 'warn') + metric('Ready for underwriting', counts.ready || 0, '✓', 'ok') + '</section>' : '')
    + '<section class="panel" aria-label="' + label + '"><div class="queue-tools"><div class="filters">'
    + (review || decided ? '<h2>' + (review ? 'Review queue' : 'Recorded decisions') + '</h2>'
      : filters.map(([id, name]) => '<button type="button" data-action="filter" data-filter="' + id + '" aria-pressed="' + (id === state.filter) + '">' + esc(name) + '</button>').join(''))
    + '</div><label class="search">' + ico('⌕') + '<input id="search" type="search" aria-label="Search submissions" placeholder="Search submissions" value="' + esc(state.search) + '"></label></div>'
    + '<div id="queue-results">' + tableList(visible) + '</div></section>';
}

function samples() {
  return '<section class="page-head"><div><h1>Sample packets</h1><p>Start a fresh case or download the source files for a new upload.</p></div></section>'
    + '<div class="sample-grid">' + state.examples.map(item => '<section class="panel"><div class="panel-body"><h2>' + esc(item.label) + '</h2>'
      + '<p class="small muted">' + esc(item.description) + '</p><div class="actions">'
      + (assistant() ? clickButton('Start fresh case', 'copy', { style: 'primary', data: { id: item.id } }) : '')
      + '</div><div class="file-list">' + item.files.map(file => '<div><a class="small" href="/samples/' + esc(item.id) + '/' + encodeURIComponent(file) + '" download>' + esc(file) + '</a></div>').join('')
      + (item.id === 'TN-1042' ? '<div><a class="small" href="/samples/TN-1042/Broker-confirmation.pdf" download>Broker-confirmation.pdf</a></div>' : '')
      + '</div></div></section>').join('') + '</div>';
}

function guide() {
  const entries = [
    ['Standard authority', 'An underwriter can quote an in-appetite case with confirmed insured property value at or below $10M. A value above $10M requires referral.'],
    ['Appetite exceptions', 'A requested guide exception must be referred at any insured value. In the synthetic guide, frame construction and unlisted activities or states require exception review.'],
    ['Demo hard exclusion', 'A verified Florida operating location is explicitly excluded by the synthetic guide. A human can decline when no referral trigger applies.'],
    ['Ready to quote', 'An unresolved property value or missing material eligibility fact holds the combined submission. Missing claims history is shown as unknown.'],
  ];
  return '<section class="page-head"><div><h1>Appetite guide</h1><p>Tarnfield demo 1.0 · Synthetic rules for evaluating the challenge.</p></div></section>'
    + '<section class="panel"><div class="panel-body guide-list">' + entries.map(([label, text]) => '<div><h2>' + esc(label) + '</h2><p>' + esc(text) + '</p></div>').join('') + '</div></section>';
}

function sourceLink(id) {
  const source = state.current?.sources.find(item => item.id === id);
  return source ? '<button type="button" class="text-button" data-action="source" data-id="' + esc(id) + '">' + esc(source.location) + ' · ' + esc(source.document) + '</button>' : '';
}

function factPanel(c) {
  if (!c.extraction) return '<div class="empty"><b>No verified evidence yet</b>Run the evidence agent to read the broker packet.</div>';
  return (c.currentExtraction ? '' : '<div class="banner warn">The packet has changed. Run extraction on the latest documents.</div>')
    + '<div class="rows">' + Object.entries(c.assessment.facts).filter(([name]) => name !== 'tiv' || c.coverages.includes('property')).map(([field, item]) => {
      const tone = { confirmed: 'green', extracted: 'blue', conflict: 'rose', missing: 'orange' }[item.state];
      const title = { confirmed: 'Confirmed', extracted: 'Extracted', conflict: 'Conflict', missing: 'Missing' }[item.state];
      const display = value => field === 'tiv' ? asMoney(value) : esc(value);
      const notes = item.state === 'conflict'
        ? item.candidates.slice(0, 6).map(candidate => '<div><span class="fact-value">' + display(candidate.value) + '</span> ' + sourceLink(candidate.sourceId) + '</div>').join('')
        : item.value !== null ? '<span class="fact-value">' + display(item.value) + '</span>' + sourceLink(item.sourceId) : '<span class="muted">Unknown</span>';
      return '<div class="fact"><div class="fact-label">' + esc(values[field]) + '</div><div class="fact-detail">' + notes + '</div><div>'
        + pill(title, tone) + (assistant() && !c.decision && c.currentExtraction
          ? '<div><button class="text-button" type="button" data-action="confirm" data-field="' + field + '">Verify / correct</button></div>' : '') + '</div></div>';
    }).join('') + '</div>';
}

function documentsPanel(c) {
  return '<section class="panel"><header class="panel-head"><h2>Broker packet</h2>'
    + (assistant() && !c.decision ? clickButton('Add files', 'add-files', { style: 'condensed', icon: '+' }) : '')
    + '</header>' + c.documents.map(document => '<div class="file-row"><a class="text-button" href="' + url(c) + '/file/' + encodeURIComponent(document.id)
      + '" target="_blank" rel="noopener">' + esc(document.name) + '</a><span class="small muted">Packet v' + document.version + '</span></div>').join('')
    + (assistant() && !c.decision && c.example === 'TN-1042' && !c.documents.some(file => file.name === 'Broker-confirmation.pdf')
      ? '<div class="panel-body">' + clickButton('Add sample broker reply', 'confirmation-sample', { style: 'condensed' }) + '</div>' : '') + '</section>';
}

function auditPanel(c) {
  if (!c.events.length) return '<div class="empty">Activity will appear as the case is processed.</div>';
  return '<ol class="timeline">' + [...c.events].reverse().map(item => '<li><div><b>' + esc(item.type) + '</b></div>'
    + '<time datetime="' + esc(item.at) + '">' + esc(timestamp(item.at)) + '</time><span class="muted"> · ' + esc(item.actor.name) + '</span>'
    + '<div class="detail">' + esc(item.detail) + '</div>'
    + (item.data?.draft ? '<div class="quote">' + esc(item.data.draft) + '</div>' : '')
    + (item.data?.packetVersion ? '<span class="small muted">Packet v' + item.data.packetVersion + '</span>' : '')
    + '</li>').join('') + '</ol>';
}

function progress(c) {
  const position = c.decision ? 3 : c.recommendation ? 2 : c.extraction ? 1 : 0;
  return '<div class="panel stages" aria-label="Case progress">'
    + ['Intake', 'Agent preparation', 'Human review', 'Decision recorded'].map((label, index) => {
      const style = index === position ? ' current' : index < position ? ' complete' : '';
      return '<span class="stage' + style + '"><i class="dot" aria-hidden="true"></i>' + esc(label) + '</span>';
    }).join(br) + '</div>';
}

function runPanel(c) {
  const blocked = Boolean(state.working) || c.run?.status === 'running';
  const failed = c.run?.status === 'failed';
  const stale = c.recommendation && !c.currentRecommendation;
  const model = state.session.model;
  let items = model?.mode === 'browser'
    ? '<p class="small muted">Both agents run on this device. The first run downloads about 100 MB; later runs reuse the downloaded model.</p>'
    : model ? '<p class="small muted">Evidence extraction and a second model review use ' + esc(model.provider) + ' · ' + esc(model.model) + '.</p>'
    : '<p class="small muted">A model connection is required to prepare this case.</p>';
  if (state.working) items += '<p data-run-progress aria-live="polite">' + esc(state.working) + '</p>';
  else if (failed) items += '<div class="banner warn">' + esc(c.run.message) + '</div>';
  else if (stale) items += '<div class="banner warn">The recommendation is from an earlier case version.</div>';
  if (!c.decision && assistant()) {
    const primary = !c.currentExtraction ? 'Run preparation' : !c.currentRecommendation ? 'Prepare recommendation' : 'Run again';
    items += '<div class="actions">' + clickButton(primary, 'run', { style: 'primary', disabled: blocked || !model })
      + (failed && c.run.stage === 'prepare' ? clickButton('Retry preparation', 'prepare', { disabled: blocked || !model }) : '')
      + (!state.working && c.run?.driver === 'browser' && c.run.status === 'running' ? clickButton('Clear interrupted run', 'browser-cancel') : '') + '</div>';
  }
  return '<section class="panel"><header class="panel-head"><h2>Agent preparation</h2>'
    + (c.extraction ? pill(c.currentExtraction ? 'Evidence read' : 'Update pending', c.currentExtraction ? 'green' : 'orange') : '')
    + '</header><div class="panel-body stack">' + items + '</div></section>';
}

function readiness(c) {
  if (!c.extraction) return '';
  const alerts = c.assessment.alerts;
  return '<section class="panel"><header class="panel-head"><h2>Decision readiness</h2>' + pill(c.assessment.hold ? 'Quote blocked' : 'Evidence review', c.assessment.hold ? 'rose' : 'blue') + '</header>'
    + '<div class="panel-body">'
    + '<div class="actions">' + c.coverages.map(line => {
      const blocked = alerts.some(alert => alert.severity === 'blocker' && (alert.coverage === line || alert.coverage === 'submission'));
      const label = line === 'property' ? 'Property' : 'General liability';
      return pill(label + (blocked ? ' · Quote blocker' : ' · No quote blocker'), blocked ? 'rose' : 'green');
    }).join('') + '</div>'
    + (alerts.length ? '<div class="side-list">' + alerts.map(alert => '<div class="alert-row ' + alert.severity + '"><span class="dot"></span><div><b>'
      + esc(values[alert.field]) + '</b><p class="muted">' + esc(alert.detail) + '</p></div></div>').join('') + '</div>' : '<p class="small muted">No quote blockers or missing document flags.</p>')
    + (c.assessment.rules.length ? '<div class="side-list">' + c.assessment.rules.map(rule => '<div class="rule-row ' + rule.severity + '"><span class="dot"></span><div><b>'
      + esc(rule.label) + '</b><div><small>' + esc(rule.detail) + '</small></div>' + sourceLink(rule.sourceId) + '</div></div>').join('') + '</div>' : '')
    + '</div></section>';
}

function recommendation(c) {
  const r = c.recommendation;
  if (!r) return '';
  return '<section class="panel"><header class="panel-head"><h2>Agent recommendation</h2>'
    + pill(c.currentRecommendation ? actionName[r.action] : 'Earlier version', r.action === 'quote' ? 'green' : 'orange') + '</header><div class="panel-body prepared">'
    + '<p><b>' + esc(r.summary) + '</b></p>' + (r.rationale.trim() === r.summary.trim() ? '' : '<p class="muted">' + esc(r.rationale) + '</p>')
    + r.evidence.map(sourceLink).join('')
    + (r.followUp ? '<details><summary class="side-title">Broker follow-up draft</summary><div class="quote">' + esc(r.followUp) + '</div></details>' : '')
    + (assistant() && r.followUp && c.currentRecommendation && !c.decision ? clickButton('Log simulated follow-up', 'mutate', { data: { op: 'follow-up' } }) : '')
    + '</div></section>';
}

function decisionPanel(c) {
  if (c.decision) {
    const d = c.decision;
    return '<section class="panel"><header class="panel-head"><h2>Underwriting decision</h2>' + statusPill(c.status) + '</header><div class="panel-body prepared">'
      + '<p><b>' + esc(actionName[d.action]) + '</b> · ' + esc(d.actor.name) + '</p><p>' + esc(d.reason) + '</p>'
      + '<p class="small muted">' + esc(timestamp(d.at)) + ' · Packet v' + d.packetVersion + ' · ' + esc(d.guide) + '</p>'
      + clickButton('View audit trail', 'tab', { data: { tab: 'history' } }) + '</div></section>';
  }
  const modelInProgress = Boolean(state.working) || c.run?.status === 'running';
  if (assistant()) {
    const handoffLogged = c.events.some(item => item.type === 'Policy system handoff' && item.data?.packetVersion === c.packetVersion);
    return '<section class="panel"><header class="panel-head"><h2>Assistant handoff</h2></header><div class="panel-body stack"><p class="small muted">'
      + (c.assessment.hold ? 'Resolve the quote blockers or leave the case visible for exception review.' : 'Send the prepared submission to underwriting for a human decision.')
      + '</p><div class="actions">' + clickButton(c.status === 'ready' ? 'Ready for underwriting' : 'Mark ready for underwriting', 'mutate', {
        style: 'primary', data: { op: 'ready' }, disabled: modelInProgress || c.assessment.hold || !c.currentRecommendation || c.status === 'ready',
      })
      + (c.status === 'ready' ? clickButton(handoffLogged ? 'Mock handoff recorded' : 'Simulate policy handoff', 'mutate', { data: { op: 'handoff' }, disabled: handoffLogged }) : '')
      + '</div></div></section>';
  }
  return '<section class="panel"><header class="panel-head"><h2>Underwriting decision</h2></header><div class="panel-body stack">'
    + '<p class="small muted">' + (c.permitted.length ? 'Review the evidence and record the submission decision with a reason.' : 'A current recommendation is required before recording a decision.') + '</p>'
    + '<div class="actions">' + ['quote', 'decline', 'refer'].map(action => clickButton(actionName[action], 'decide', {
      style: action === c.assessment.action ? 'primary' : '', data: { choice: action }, disabled: !c.permitted.includes(action) || modelInProgress,
    })).join('') + '</div></div></section>';
}

function detail(c) {
  return '<div class="back">' + clickButton('Back to submissions', 'back', { style: 'plain condensed', icon: '‹' }) + '</div>'
    + '<section class="page-head"><div><div class="case-title"><h1>' + esc(c.label) + '</h1>' + statusPill(c.status) + '</div>'
    + '<div class="case-meta-line"><span>' + esc(c.id) + '</span><span>' + esc(c.broker) + '</span><span>' + esc(coverage(c)) + '</span></div></div>'
    + (c.assessment.facts.tiv.value ? '<div><span class="small muted">Total insured value</span><div class="metric-value">' + asMoney(c.assessment.facts.tiv.value) + '</div></div>' : '')
    + '</section>' + progress(c)
    + '<div class="case-layout"><div class="stack"><section class="panel"><div class="section-tabs">'
    + [['facts', 'Evidence and facts'], ['history', 'Audit trail']].map(([tab, label]) => '<button data-action="tab" data-tab="' + tab + '" aria-pressed="' + (tab === state.tab) + '">' + label + '</button>').join('')
    + '</div>' + (state.tab === 'facts' ? factPanel(c) : auditPanel(c)) + '</section>' + documentsPanel(c) + '</div>'
    + '<aside class="stack" aria-label="Case preparation and decision">' + runPanel(c) + readiness(c) + recommendation(c) + decisionPanel(c) + '</aside></div>';
}

function login() {
  return '<main class="launch" id="main"><section class="panel login">' + brand()
    + '<h1>Reviewer access</h1><p class="muted">Enter the demo code supplied with the submission.</p>'
    + '<form class="fields" data-form="login"><label>Access code<input type="password" name="code" required autocomplete="current-password"></label>'
    + '<button class="button primary">Open workbench</button></form></section></main>';
}

function render() {
  if (!state.session || state.session.locked) { app.innerHTML = login(); return; }
  const view = state.current ? detail(state.current) : state.page === 'samples' ? samples() : state.page === 'guide' ? guide() : queue();
  app.innerHTML = shell(view);
}

function modal(title, intro, form, formId, confirmLabel) {
  dialog.innerHTML = '<div class="dialog-title"><h2 id="dialog-title">' + esc(title) + '</h2>' + clickButton('Close', 'close', { style: 'plain condensed' }) + '</div>'
    + (intro ? '<p class="small muted">' + esc(intro) + '</p>' : '')
    + (formId ? '<form class="fields" data-form="' + formId + '"><div class="fields">' + form + '</div><div class="form-actions">'
      + clickButton('Cancel', 'close') + '<button class="button primary" type="submit">' + esc(confirmLabel) + '</button></div></form>' : form);
  if (!dialog.open) dialog.showModal();
}

function openIntake() {
  modal('New submission', 'Use synthetic data and selectable-text PDFs or XLSX files.', '<label>Insured organization<input name="insured" required maxlength="100"></label>'
    + '<label>Broker<input name="broker" required maxlength="100"></label>'
    + '<fieldset><legend>Requested coverage</legend><label class="check"><input type="checkbox" name="coverage" value="property" checked>Property</label>'
    + '<label class="check"><input type="checkbox" name="coverage" value="gl">General liability</label></fieldset>'
    + '<label>Broker packet<input name="files" type="file" accept=".pdf,.xlsx" multiple required></label>', 'intake', 'Create submission');
}

function chooseEvidence(field) {
  const c = state.current;
  const value = c.assessment.facts[field];
  const options = [...c.sources].sort((a, b) => Number(b.document === 'Broker-confirmation.pdf') - Number(a.document === 'Broker-confirmation.pdf'));
  const choices = options.map(source => '<option value="' + esc(source.id) + '">' + esc(source.document + ' · ' + source.location) + '</option>').join('');
  modal('Verify ' + values[field].toLowerCase(), 'Confirm the material value and cite the evidence used.', '<input type="hidden" name="field" value="' + esc(field) + '">'
    + '<label>Confirmed value<input name="value" required value="' + esc(value.value ?? '') + '"></label>'
    + '<label>Evidence<select name="sourceId" required><option value="">Choose a source</option>' + choices + '</select></label>'
    + '<label>Verification note<textarea name="reason" required placeholder="What did you verify?"></textarea></label>', 'confirm', 'Record verification');
}

function showSource(id) {
  const c = state.current;
  const source = c.sources.find(item => item.id === id);
  if (!source) return;
  const href = url(c) + '/file/' + encodeURIComponent(source.documentId) + (source.page ? '#page=' + source.page : '');
  modal(source.document, source.location, '<pre class="evidence-text">' + esc(source.text) + '</pre><a class="button" href="' + href + '" target="_blank" rel="noopener">Open original document</a>');
}

async function openCase(id) {
  state.current = await request('/api/cases/' + encodeURIComponent(id));
  state.tab = 'facts';
  render();
  window.scrollTo(0, 0);
}

async function changeCase(op, payload = {}, c = state.current) {
  if (!c) return null;
  const body = payload instanceof FormData ? payload : { ...payload, revision: c.revision };
  const next = await request(url(c) + '/' + op, body);
  if (state.current?.id === c.id) state.current = next;
  await reloadCases();
  render();
  return next;
}

function runOnDevice(task) {
  if (!inferenceWorker) inferenceWorker = new Worker('/inference-worker.js', { type: 'module' });
  const worker = inferenceWorker;
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      worker.removeEventListener('message', message);
      worker.removeEventListener('error', fail);
    };
    const fail = () => {
      cleanup();
      worker.terminate();
      inferenceWorker = null;
      reject(new Error('The browser could not load or run the on-device model. Retry with a current desktop browser and a network connection.'));
    };
    const message = event => {
      if (event.data.type === 'progress') {
        state.working = event.data.message;
        const status = document.querySelector('[data-run-progress]');
        if (status) status.textContent = state.working;
      } else {
        cleanup();
        if (event.data.type === 'result') resolve(event.data.result);
        else reject(new Error(event.data.message));
      }
    };
    timer = setTimeout(fail, 430_000);
    worker.addEventListener('message', message);
    worker.addEventListener('error', fail);
    worker.postMessage(task);
  });
}

async function runStage(stage, c) {
  const started = await changeCase(stage, {}, c);
  if (!started.browserTask) return started;
  let result;
  try {
    result = await runOnDevice(started.browserTask);
  } catch (error) {
    return changeCase('browser-result', { runId: started.browserTask.id, error: error.message }, started);
  }
  return changeCase('browser-result', { runId: started.browserTask.id, result }, started);
}

async function runAgent(prepareOnly = false) {
  let c = state.current;
  if (state.working || !c) return;
  try {
    if (!prepareOnly) {
      state.working = 'Reading documents and extracting evidence…';
      render();
      c = await runStage('extract', c);
      if (c.run?.status === 'failed') { notify(c.run.message, true); return; }
    }
    if (state.current?.id !== c.id) return;
    state.working = 'Checking rules and drafting the case recommendation…';
    render();
    c = await runStage('prepare', c);
    notify(c.run?.status === 'failed' ? c.run.message : 'Case preparation complete.', c.run?.status === 'failed');
  } finally {
    state.working = '';
    render();
  }
}

async function start() {
  state.session = await request('/api/session');
  if (!state.session.locked) {
    state.examples = await request('/samples/manifest.json');
    await reloadCases();
  }
  render();
}
function applySearch(value) {
  state.search = value;
  const old = document.querySelector('#queue-results');
  if (!old) return;
  const original = queue();
  const scratch = document.createElement('template');
  scratch.innerHTML = original;
  old.replaceWith(scratch.content.querySelector('#queue-results'));
}
document.addEventListener('input', event => { if (event.target.id === 'search') applySearch(event.target.value); });
document.addEventListener('change', async event => {
  if (event.target.id !== 'role') return;
  try {
    state.session = await request('/api/session', { role: event.target.value });
    render();
    document.querySelector('#role')?.focus();
  } catch (error) { notify(error.message, true); render(); }
});
document.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const { action, id, page, filter, tab, field, op } = button.dataset;
  try {
    if (action === 'nav' || action === 'back') {
      state.current = null;
      state.page = action === 'nav' ? page : state.page;
      state.search = '';
      state.filter = 'all';
      render();
      window.scrollTo(0, 0);
    } else if (action === 'case') await openCase(id);
    else if (action === 'filter') { state.filter = filter; render(); }
    else if (action === 'tab') { state.tab = tab; render(); }
    else if (action === 'new') openIntake();
    else if (action === 'close') dialog.close();
    else if (action === 'browser-cancel') await changeCase(action, { runId: state.current.run.id });
    else if (action === 'source') showSource(id);
    else if (action === 'confirm') chooseEvidence(field);
    else if (action === 'add-files') modal('Add broker evidence', 'New documents create a fresh packet version. Prior evidence remains in the case.',
      '<label>Attachments<input name="files" type="file" accept=".pdf,.xlsx" multiple required></label>', 'upload', 'Add evidence');
    else if (action === 'run' || action === 'prepare') await runAgent(action === 'prepare' || (state.current.currentExtraction && !state.current.currentRecommendation));
    else if (action === 'confirmation-sample' || action === 'mutate') {
      await changeCase(action === 'confirmation-sample' ? action : op);
      notify(action === 'confirmation-sample' ? 'Broker reply added. Run the agents on the updated packet.' : 'Case updated.');
    } else if (action === 'copy') {
      button.disabled = true;
      try {
        const created = await request('/api/fixtures', { example: id });
        await reloadCases();
        state.page = 'inbox';
        await openCase(created.id);
      } finally { button.disabled = false; }
    } else if (action === 'decide') {
      const actual = button.dataset.choice;
      modal('Record ' + actionName[actual].toLowerCase(), 'This action records your decision for the full submission.',
        '<input type="hidden" name="action" value="' + esc(actual) + '">'
        + '<label>Decision reason<textarea name="reason" minlength="6" maxlength="600" required placeholder="Explain what evidence and rules informed your decision."></textarea></label>',
        'decision', 'Record ' + actionName[actual].toLowerCase());
    }
  } catch (error) { notify(error.message, true); }
});
document.addEventListener('submit', async event => {
  const form = event.target.closest('form[data-form]');
  if (!form) return;
  event.preventDefault();
  const submitter = event.submitter;
  if (submitter) submitter.disabled = true;
  try {
    const data = new FormData(form);
    const type = form.dataset.form;
    if (type === 'login') {
      state.session = await request('/api/session', { code: data.get('code') });
      state.examples = await request('/samples/manifest.json');
      await reloadCases();
      render();
    } else if (type === 'intake') {
      const created = await request('/api/cases', data);
      dialog.close();
      await reloadCases();
      await openCase(created.id);
    } else {
      await changeCase(type, type === 'upload' ? data : Object.fromEntries(data.entries()));
      dialog.close();
      notify(type === 'decision' ? 'Underwriting decision recorded.' : 'Evidence updated.');
    }
  } catch (error) { notify(error.message, true); }
  finally { if (submitter) submitter.disabled = false; }
});
start().catch(error => { app.innerHTML = '<main class="launch" id="main"><div><h2>Workbench unavailable</h2><p>' + esc(error.message) + '</p></div></main>'; });
