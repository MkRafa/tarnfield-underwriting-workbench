import { assets, examples } from 'tarnfield:assets';
import { ACTORS, FIELDS, addDocuments, assess, caseView, collectCandidates, event, inputId, makeCase, normalized, recordDecision, sourceSupports } from './domain.mjs';
import { DOCUMENT_TYPES, FILE_LIMIT, PACKET_LIMIT, documentType, readDocument } from './documents.mjs';
import { BROWSER_MODEL, extract, modelStatus, prepare } from './model.mjs';
import { createStorage } from './storage.mjs';
import { newSession, readSession, setSession } from './session.mjs';

const system = { id: 'workbench', name: 'Workbench' };
const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
const problem = (error, status) => json({ error }, status);
const noAccess = () => problem('Switch to the appropriate demo role to perform this action.', 403);
const clean = (value, size) => typeof value === 'string' ? value.trim().slice(0, size) : '';
const bytesFrom = base64 => Uint8Array.from(atob(base64), character => character.charCodeAt(0));
const runActive = c => c.run?.status === 'running' && Date.now() - Date.parse(c.run.startedAt) < (c.run.driver === 'browser' ? 480_000 : 180_000);

function asset(path) {
  return Object.hasOwn(assets, path) ? assets[path] : null;
}

function sampleDocument(item, name, version = 1) {
  const type = documentType(name);
  return {
    id: crypto.randomUUID(), name, type, version, at: new Date().toISOString(),
    assetPath: '/samples/' + item.id + '/' + name,
  };
}

function sampleCase(item, id = item.id) {
  const now = new Date(Date.now() - item.age * 60_000).toISOString();
  const demo = makeCase({
    id, label: item.label, broker: item.broker, coverages: item.coverages,
    documents: item.files.map(name => sampleDocument(item, name)),
    now, example: item.id,
  });
  event(demo, system, 'Broker packet received', demo.documents.length + ' attachments from ' + item.broker, { packetVersion: 1 });
  demo.events[0].at = now;
  return demo;
}

async function inbox(store, workspace) {
  let items = await store.list(workspace);
  if (!items.length) {
    for (const item of examples) await store.add(workspace, sampleCase(item));
    items = await store.list(workspace);
  }
  return items.map(c => {
    const assessment = assess(c);
    return {
      id: c.id, label: c.label, broker: c.broker, coverages: c.coverages, status: c.status,
      updatedAt: c.updatedAt, createdAt: c.createdAt, files: c.documents.length, example: c.example,
      blockers: c.extraction ? assessment.alerts.filter(alert => alert.severity === 'blocker').length : 0,
      tiv: c.extraction ? assessment.facts.tiv.value : null,
    };
  });
}

async function loadBytes(store, workspace, document) {
  const fixture = document.assetPath ? asset(document.assetPath) : null;
  if (fixture) return bytesFrom(fixture.data);
  return store.getDocument(workspace, document.id);
}

async function parsePacket(store, workspace, c) {
  const all = [];
  const warnings = [];
  for (const document of c.documents) {
    const bytes = await loadBytes(store, workspace, document);
    if (!bytes) { warnings.push(document.name + ' could not be loaded.'); continue; }
    try {
      const sources = await readDocument(document, bytes);
      if (!sources.length) warnings.push(document.name + ' contains no readable text or cells.');
      all.push(...sources);
    } catch (error) { warnings.push(error.message); }
  }
  const priority = [...all].sort((a, b) => Number(/total insured value|confirmed total/i.test(b.text)) - Number(/total insured value|confirmed total/i.test(a.text)));
  let used = 0;
  const promptSources = priority.filter(source => {
    if (used + source.text.length > 16_000) return false;
    used += source.text.length;
    return true;
  });
  if (!promptSources.length) throw new Error('No readable evidence found. Try a selectable-text PDF or a valid XLSX schedule.');
  if (promptSources.length < all.length) warnings.push('Some evidence was outside the demo model input limit.');
  return { sources: all.slice(0, 140), promptSources, warnings };
}

async function deliverDocument(store, workspace, c, id, request) {
  const document = c.documents.find(item => item.id === id);
  if (!document) return problem('Attachment not found.', 404);
  const bytes = await loadBytes(store, workspace, document);
  if (!bytes) return problem('Attachment not found.', 404);
  const inline = document.type === 'pdf' && new URL(request.url).searchParams.get('download') !== '1';
  return new Response(bytes, {
    headers: {
      'Content-Type': DOCUMENT_TYPES[document.type], 'Cache-Control': 'private, no-store',
      'Content-Disposition': (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(document.name),
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function caseId() {
  return 'TN-' + crypto.randomUUID().slice(0, 6).toUpperCase();
}

async function intake(request, store, session) {
  const form = await request.formData();
  const label = clean(form.get('insured'), 100);
  const broker = clean(form.get('broker'), 100);
  const coverages = [...new Set(form.getAll('coverage').filter(item => ['property', 'gl'].includes(item)))];
  if (!label || !broker || !coverages.length) return problem('Enter the insured, broker and requested coverage.', 400);
  if ((await store.list(session.workspace)).length >= 25) return problem('This demo workspace has reached its case limit.', 409);
  const uploads = form.getAll('files');
  const validation = checkUploads(uploads, 0);
  if (validation) return problem(validation, 400);
  const documents = await saveUploads(store, session.workspace, uploads, 1);
  const c = makeCase({ id: caseId(), label, broker, coverages, documents });
  event(c, ACTORS[session.role], 'Broker packet received', documents.length + ' attachments from ' + broker, { packetVersion: 1 });
  await store.add(session.workspace, c);
  return json(caseView(c), 201);
}

function checkUploads(uploads, fileCount) {
  if (!uploads.length || uploads.length + fileCount > PACKET_LIMIT) return 'Attach one to eight files per packet.';
  if (uploads.some(file => !(file instanceof File) || !documentType(file.name) || !file.size || file.size > FILE_LIMIT)) {
    return 'Use PDF or XLSX attachments of at most 768 KB each.';
  }
  return null;
}

async function saveUploads(store, workspace, uploads, version) {
  const documents = [];
  for (const file of uploads) {
    const name = clean(file.name, 115);
    const document = { id: crypto.randomUUID(), name, type: documentType(file.name), version, at: new Date().toISOString() };
    await store.addDocument(workspace, document.id, new Uint8Array(await file.arrayBuffer()));
    documents.push(document);
  }
  return documents;
}

function completeExtraction(c, parsed, result) {
  c.sources = parsed.sources;
  c.candidates = collectCandidates(result.result, parsed.promptSources);
  c.extraction = {
    id: c.run.id, provider: result.provider, model: result.model, packetVersion: c.packetVersion,
    warnings: parsed.warnings, at: new Date().toISOString(),
  };
  c.status = 'review';
  event(c, system, 'Evidence extracted', c.candidates.length + ' cited observations', { run: c.extraction, candidates: c.candidates });
}

function completePreparation(c, assessment, result) {
  c.recommendation = { id: c.run.id, ...result, inputId: inputId(c), packetVersion: c.packetVersion, at: new Date().toISOString(), guide: assessment.guide };
  c.status = assessment.hold ? 'waiting' : 'review';
  event(c, system, 'Recommendation prepared', c.recommendation.action, { recommendation: c.recommendation, rules: assessment.rules });
}

function failRun(c, error) {
  const message = error.name === 'TimeoutError' || error.name === 'AbortError'
    ? 'The model run timed out. Retry this step when the provider is ready.'
    : clean(error.message, 240) || 'The agent run failed.';
  c.run = { id: c.run.id, stage: c.run.stage, driver: c.run.driver, startedAt: c.run.startedAt, status: 'failed', endedAt: new Date().toISOString(), message };
  event(c, system, 'Agent run failed', message, { runId: c.run.id, stage: c.run.stage });
}

function succeedRun(c) {
  c.run = { id: c.run.id, stage: c.run.stage, driver: c.run.driver, startedAt: c.run.startedAt, status: 'succeeded', endedAt: new Date().toISOString() };
}

function sentence(text) {
  const value = clean(text, 450).replace(/\s+/g, ' ');
  return value && /[.!?]$/.test(value) ? value : value ? value + '.' : '';
}

function browserInputs(c) {
  const assessment = assess(c);
  const notable = assessment.rules.find(rule => rule.severity === assessment.action);
  const blocker = assessment.alerts.find(alert => alert.severity === 'blocker');
  const conflict = assessment.facts.tiv.state === 'conflict';
  const statements = [];
  if (assessment.action === 'refer' && notable) {
    statements.push(notable.id === 'AUTH-TIV-01'
      ? 'The verified total insured value exceeds the standard underwriting authority. The underwriter should refer the full submission for higher authority. ' + notable.detail
      : 'The requested risk needs an exception to the appetite guide. The underwriter should refer the submission. ' + notable.label + '.');
  }
  if (assessment.action === 'decline' && notable) statements.push(notable.label + '. ' + notable.detail);
  if (assessment.action === 'review' && blocker) statements.push(blocker.detail);
  if (assessment.action === 'quote') statements.push('The available evidence is within the synthetic appetite and standard authority rules.');
  const followUp = conflict
    ? 'Please confirm which total insured value underwriting should use and share the current location schedule.'
    : blocker ? 'Please provide the evidence needed to verify the ' + FIELDS[blocker.field].toLowerCase() + '.'
    : '';
  const evidence = [...new Set([notable?.sourceId, ...Object.values(assessment.facts)
    .flatMap(fact => [fact.sourceId, ...fact.candidates.map(item => item.sourceId)])].filter(Boolean))].slice(0, 9);
  return { input: { narrative: statements.join(' '), followUp }, evidence, assessment };
}

async function finishBrowser(store, session, c, payload) {
  if (c.run?.driver !== 'browser' || c.run.status !== 'running' || c.run.id !== payload.runId) {
    return problem('This browser run has already ended. Refresh the case to continue.', 409);
  }
  if (!runActive(c) && !payload.error) return problem('This browser run expired. Start a new run.', 409);
  try {
    if (payload.error) throw new Error(clean(payload.error, 220) || 'The browser model run failed.');
    if (c.run.stage === 'extract') {
      const facts = payload.result?.facts;
      if (!Array.isArray(facts) || facts.length > 60 || facts.some(fact => typeof fact?.field !== 'string' || typeof fact?.value !== 'string' || fact.value.length > 180 || typeof fact?.sourceId !== 'string')) {
        throw new Error('The browser model returned an invalid evidence response.');
      }
      const ids = new Set(c.run.sourceIds);
      completeExtraction(c, {
        sources: c.sources, promptSources: c.sources.filter(source => ids.has(source.id)), warnings: c.run.warnings,
      }, { ...BROWSER_MODEL, result: { facts } });
    } else {
      const { input, evidence, assessment } = browserInputs(c);
      const modelSummary = sentence(payload.result?.summary);
      if (!modelSummary) throw new Error('The browser model returned no review summary. Retry the preparation step.');
      const draft = sentence(payload.result?.followUp);
      const followUp = input.followUp ? (draft.length >= 18 ? draft : input.followUp) : '';
      completePreparation(c, assessment, {
        provider: BROWSER_MODEL.provider, model: BROWSER_MODEL.model, action: assessment.action,
        summary: sentence(input.narrative), rationale: modelSummary, followUp, evidence,
      });
    }
    succeedRun(c);
  } catch (error) { failRun(c, error); }
  if (!await store.save(session.workspace, c)) return problem('The case changed before this run finished. Refresh to see the latest results.', 409);
  return json(caseView(c));
}

async function execution(env, store, session, c, stage) {
  const browser = modelStatus(env).mode === 'browser';
  if (c.events.filter(item => item.type === 'Agent run started').length >= 24) return problem('This demo case has reached its model-run limit. Start a fresh case to continue.', 429);
  if (stage === 'prepare' && c.extraction?.packetVersion !== c.packetVersion) {
    return problem('Extract the current packet before preparing the recommendation.', 409);
  }
  const actor = ACTORS[session.role];
  const id = crypto.randomUUID();
  const pretty = stage === 'extract' ? 'Evidence extraction' : 'Case preparation';
  c.run = { id, stage, driver: browser ? 'browser' : 'server', status: 'running', startedAt: new Date().toISOString() };
  event(c, actor, 'Agent run started', pretty, { id, stage, packetVersion: c.packetVersion });
  if (!await store.save(session.workspace, c)) return problem('The case changed. Refresh to continue.', 409);
  try {
    if (stage === 'extract') {
      const parsed = await parsePacket(store, session.workspace, c);
      if (browser) {
        const promptSources = parsed.promptSources.slice(0, 50);
        c.sources = [...new Map([...promptSources, ...parsed.sources].map(source => [source.id, source])).values()].slice(0, 140);
        c.run.sourceIds = promptSources.map(source => source.id);
        c.run.warnings = parsed.warnings;
        if (!await store.save(session.workspace, c)) return problem('The packet changed while it was being read.', 409);
        return json({ ...caseView(c), browserTask: { id, stage, sources: promptSources.map(({ id, text }) => ({ id, text })) } });
      }
      const result = await extract(env, parsed.promptSources);
      completeExtraction(c, parsed, result);
    } else {
      if (browser) return json({ ...caseView(c), browserTask: { id, stage, ...browserInputs(c).input } });
      const assessment = assess(c);
      completePreparation(c, assessment, await prepare(env, assessment, c.coverages, c.label));
    }
    succeedRun(c);
  } catch (error) { failRun(c, error); }
  if (!await store.save(session.workspace, c)) return problem('The case changed before this run finished. Refresh to see the latest results.', 409);
  return json(caseView(c));
}

async function handleCase(request, env, store, session, match) {
  const [, id, operation, attachment] = match;
  const c = await store.get(session.workspace, id);
  if (!c) return problem('Submission not found.', 404);
  if (!operation && request.method === 'GET') return json(caseView(c));
  if (operation === 'file' && request.method === 'GET') return deliverDocument(store, session.workspace, c, attachment, request);
  if (request.method !== 'POST') return problem('Method not allowed.', 405);
  const actor = ACTORS[session.role];
  if ((operation === 'decision') !== (session.role === 'underwriter')) return noAccess();
  if (c.decision) return problem('A decision is already recorded for this submission.', 409);
  if (operation === 'browser-result' || operation === 'browser-cancel') {
    const payload = await request.json();
    if (payload.revision !== c.revision) return problem('This submission changed. Refresh before trying again.', 409);
    return finishBrowser(store, session, c, operation === 'browser-cancel' ? { ...payload, error: 'The reviewer canceled the browser model run.' } : payload);
  }
  if (runActive(c)) return problem('An agent run is in progress. Refresh when it finishes.', 409);

  if (operation === 'upload') {
    const form = await request.formData();
    const files = form.getAll('files');
    const validation = checkUploads(files, c.documents.length);
    if (validation) return problem(validation, 400);
    addDocuments(c, await saveUploads(store, session.workspace, files, c.packetVersion + 1), actor);
  } else {
    const payload = await request.json();
    if (payload.revision !== c.revision) return problem('This submission changed. Refresh before trying again.', 409);
    if (operation === 'extract' || operation === 'prepare') return execution(env, store, session, c, operation);
    if (operation === 'confirm') {
      if (!Object.hasOwn(FIELDS, payload.field) || c.extraction?.packetVersion !== c.packetVersion) return problem('Extract the current packet before confirming evidence.', 409);
      const source = c.sources.find(item => item.id === payload.sourceId);
      const value = normalized(payload.field, payload.value);
      const reason = clean(payload.reason, 400);
      if (!value || !source?.text || !sourceSupports(payload.field, value, source) || !reason) {
        return problem('Choose a source that supports the value and add a reason.', 400);
      }
      c.confirmed[payload.field] = { id: crypto.randomUUID(), sourceId: source.id, value, reason, actor, packetVersion: c.packetVersion };
      c.status = 'review';
      event(c, actor, FIELDS[payload.field] + ' verified', reason, c.confirmed[payload.field]);
    } else if (operation === 'ready') {
      const view = caseView(c);
      if (view.assessment.hold || !view.currentRecommendation) {
        return problem('Resolve quote blockers and prepare a current recommendation before marking the case ready.', 409);
      }
      if (c.status === 'ready') return json(view);
      c.status = 'ready';
      event(c, actor, 'Prepared for underwriting review', 'Submission and current recommendation handed to underwriting.', { packetVersion: c.packetVersion });
    } else if (operation === 'follow-up') {
      const view = caseView(c);
      if (!view.currentRecommendation || !clean(c.recommendation.followUp, 2400)) return problem('Prepare a current broker follow-up first.', 409);
      c.status = 'waiting';
      event(c, actor, 'Broker follow-up logged', 'Simulated outbound broker message.', { draft: c.recommendation.followUp, packetVersion: c.packetVersion });
    } else if (operation === 'confirmation-sample') {
      const item = examples.find(sample => sample.id === c.example);
      if (!item || item.id !== 'TN-1042') return problem('This case has no sample broker reply.', 404);
      if (c.documents.length >= PACKET_LIMIT || c.documents.some(document => document.name === 'Broker-confirmation.pdf')) return problem('The sample reply has already been added or the packet is full.', 409);
      addDocuments(c, [sampleDocument(item, 'Broker-confirmation.pdf', c.packetVersion + 1)], actor);
    } else if (operation === 'handoff') {
      const view = caseView(c);
      if (c.status !== 'ready' || !view.currentRecommendation) return problem('Prepare the submission before simulating a policy system handoff.', 409);
      if (c.events.some(item => item.type === 'Policy system handoff' && item.data?.packetVersion === c.packetVersion)) return json(view);
      event(c, actor, 'Policy system handoff', 'Prepared case snapshot recorded in the mock policy system.', {
        policyReference: 'MOCK-' + c.id, packetVersion: c.packetVersion, facts: view.assessment.facts,
      });
    } else if (operation === 'decision') {
      const reason = clean(payload.reason, 600);
      if (reason.length < 6) return problem('Record a brief reason with the underwriting decision.', 400);
      if (!recordDecision(c, actor, payload.action, reason)) return problem('That decision is unavailable for the current evidence, readiness or authority.', 409);
    } else {
      return problem('Action not found.', 404);
    }
  }
  if (!await store.save(session.workspace, c)) return problem('The case changed. Refresh before trying again.', 409);
  return json(caseView(c));
}

async function api(request, env, url) {
  if (request.method !== 'GET' && request.headers.get('origin') && request.headers.get('origin') !== url.origin) return problem('Cross-site requests are unavailable.', 403);
  const store = createStorage(env.DB);
  const session = await readSession(env, request);
  const path = url.pathname;
  if (path === '/api/session' && request.method === 'GET') {
    if (!session && env.DEMO_CODE) return json({ locked: true });
    const actor = session || newSession();
    return json({
      role: actor.role, actor: ACTORS[actor.role], model: modelStatus(env),
    }, 200, session ? {} : { 'Set-Cookie': await setSession(env, request, actor) });
  }
  if (path === '/api/session' && request.method === 'POST') {
    const input = await request.json();
    if (!session && env.DEMO_CODE && input.code !== env.DEMO_CODE) return problem('Enter the reviewer access code.', 401);
    const identity = session || newSession();
    if (['assistant', 'underwriter'].includes(input.role)) identity.role = input.role;
    return json({ role: identity.role, actor: ACTORS[identity.role], model: modelStatus(env) }, 200, {
      'Set-Cookie': await setSession(env, request, identity),
    });
  }
  if (!session) return problem('Start a reviewer session first.', 401);
  if (path === '/api/cases' && request.method === 'GET') return json(await inbox(store, session.workspace));
  if (path === '/api/cases' && request.method === 'POST') {
    if (session.role !== 'assistant') return noAccess();
    return intake(request, store, session);
  }
  if (path === '/api/fixtures' && request.method === 'POST') {
    if (session.role !== 'assistant') return noAccess();
    const input = await request.json();
    const item = examples.find(sample => sample.id === input.example);
    if (!item) return problem('Sample packet not found.', 404);
    if ((await store.list(session.workspace)).length >= 25) return problem('This demo workspace has reached its case limit.', 409);
    const c = sampleCase(item, caseId());
    await store.add(session.workspace, c);
    return json(caseView(c), 201);
  }
  const match = /^\/api\/cases\/([A-Z0-9-]+)(?:\/([a-z-]+)(?:\/([a-z0-9-]+))?)?$/.exec(path);
  if (match) return handleCase(request, env, store, session, match);
  return problem('Endpoint not found.', 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await api(request, env, url);
      const path = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
      if (path.startsWith('/samples/') && env.DEMO_CODE && !await readSession(env, request)) return problem('Enter the reviewer code first.', 401);
      const file = asset(path);
      if (!file) return new Response('Not found', { status: 404 });
      const runtimePolicy = path === '/inference-worker.js' ? "script-src 'self' blob: 'wasm-unsafe-eval' https://cdn.jsdelivr.net;" : "script-src 'self';";
      return new Response(bytesFrom(file.data), {
        headers: {
          'Content-Type': file.mime, 'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-cache',
          'Content-Security-Policy': "default-src 'self'; " + runtimePolicy + " worker-src 'self' blob:; img-src 'self' data:; connect-src 'self' https://cdn.jsdelivr.net https://huggingface.co https://*.huggingface.co https://*.hf.co https://*.xethub.hf.co; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'",
        },
      });
    } catch (error) {
      if (error instanceof SyntaxError) return problem('The request body is unreadable.', 400);
      console.error('Workbench request failed:', error.name, error.message);
      return problem('The workbench could not complete this request. Try again.', 500);
    }
  },
};
