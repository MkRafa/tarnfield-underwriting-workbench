import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import worker from '../dist/server/index.js';
import { amountFrom } from '../src/domain.mjs';

function environment() {
  const database = new DatabaseSync(':memory:');
  database.exec(readFileSync(new URL('../drizzle/0000_initial.sql', import.meta.url), 'utf8'));
  const DB = { prepare(sql) {
    return { bind(...values) {
      const query = database.prepare(sql);
      return {
        first: async () => query.get(...values),
        all: async () => ({ results: query.all(...values) }),
        run: async () => ({ meta: { changes: query.run(...values).changes } }),
      };
    } };
  } };
  const env = { DB, SESSION_SECRET: 'test-session-secret-only-for-tests', OPENAI_API_KEY: 'test-key-not-used-for-network', INFERENCE_FETCH: deterministicProvider };
  return { env, close: () => database.close() };
}

async function deterministicProvider(_url, request) {
  const data = JSON.parse(request.body);
  const context = JSON.parse(data.input[1].content);
  const facts = [];
  const labels = { 'Named insured': 'insured', 'Business activity': 'industry', 'Operating state': 'state', 'Building type': 'building', 'Claims history': 'claims' };
  for (const source of context.sources ?? []) {
    for (const [label, field] of Object.entries(labels)) {
      const match = new RegExp(label + ': *([^\\n]+)').exec(source.text);
      if (match) facts.push({ field, value: match[1].trim(), sourceId: source.id });
    }
  }
  const output = data.text.format.name === 'submission_facts' ? { facts } : {
    summary: 'Test provider reviewed the cited facts.',
    rationale: 'Test provider summarized the deterministic rule action.',
    followUp: context.alerts.length ? 'Please confirm the outstanding information in the application.' : '',
    evidence: context.allowedEvidence.slice(0, 2),
  };
  return Response.json({ output: [{ content: [{ type: 'output_text', text: JSON.stringify(output) }] }] });
}

function client(env) {
  let cookie;
  async function call(path, body, expected = 200) {
    const multipart = body instanceof FormData;
    const request = new Request('http://tarnfield.test' + path, {
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined && !multipart ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { method: 'POST', body: multipart ? body : JSON.stringify(body) } : {}),
    });
    const response = await worker.fetch(request, env);
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  const act = (c, action, data = {}, expected = 200) => call('/api/cases/' + c.id + '/' + action, { revision: c.revision, ...data }, expected);
  const role = name => call('/api/session', { role: name });
  return { call, act, role };
}

async function fresh(api, example) {
  await api.call('/api/session');
  return api.call('/api/fixtures', { example }, 201);
}

test('USD parser keeps the $10M boundary exact and rejects ambiguous values', () => {
  assert.equal(amountFrom('USD $10,000,000'), 10_000_000);
  assert.equal(amountFrom('10.01 million'), 10_010_000);
  assert.equal(amountFrom('10–12 million'), null);
  assert.equal(amountFrom('Unknown'), null);
});

test('mixed submission blocks quote, preserves evidence versions and ends in one referral', async t => {
  const { env, close } = environment();
  t.after(close);
  const api = client(env);
  let c = await fresh(api, 'TN-1042');
  c = await api.act(c, 'extract');
  assert.equal(c.run.status, 'succeeded');
  assert.equal(c.assessment.facts.tiv.state, 'conflict');
  assert.deepEqual(c.assessment.facts.tiv.candidates.filter(item => item.value).map(item => item.value).sort(), [10400000, 9800000]);
  assert.equal(c.assessment.facts.claims.state, 'missing');
  c = await api.act(c, 'prepare');
  assert.equal(c.recommendation.action, 'review');
  await api.act(c, 'ready', {}, 409);
  const stale = c;
  c = await api.act(c, 'confirmation-sample');
  await api.act(stale, 'prepare', {}, 409);
  assert.equal(c.currentRecommendation, false);
  c = await api.act(c, 'extract');
  const confirmation = c.sources.find(source => source.document === 'Broker-confirmation.pdf');
  await api.act(c, 'confirm', { field: 'tiv', value: '11100000', sourceId: confirmation.id, reason: 'Unsupported value' }, 400);
  c = await api.act(c, 'confirm', { field: 'tiv', value: '10400000', sourceId: confirmation.id, reason: 'Verified with broker reply' });
  c = await api.act(c, 'prepare');
  assert.equal(c.assessment.action, 'refer');
  assert.equal(c.assessment.facts.tiv.value, 10400000);
  c = await api.act(c, 'ready');
  await api.act(c, 'decision', { action: 'refer', reason: 'Authority limit' }, 403);
  await api.role('underwriter');
  await api.act(c, 'decision', { action: 'quote', reason: 'Authority limit' }, 409);
  c = await api.act(c, 'decision', { action: 'refer', reason: 'Confirmed value above standard authority' });
  assert.equal(c.status, 'referred');
  assert.equal(c.decision.actor.id, 'underwriter-jamie');
  assert.equal(c.decision.packetVersion, 2);
  assert.equal(c.decision.recommendation.action, 'refer');
  assert.equal(c.decision.facts.tiv.candidates.some(candidate => candidate.value === 9800000), true);
  assert.equal(c.events.filter(item => item.type === 'Referred to higher authority').length, 1);
  await api.act(c, 'decision', { action: 'refer', reason: 'Repeated action' }, 409);
  const stranger = client(env);
  await stranger.call('/api/session');
  await stranger.call('/api/cases/' + c.id, undefined, 404);
});

test('a quote at the exact cap, a hard decline, and a below-cap exception stay distinct', async t => {
  const { env, close } = environment();
  t.after(close);
  const api = client(env);
  for (const [example, outcome] of [['TN-1041', 'quote'], ['TN-1040', 'decline'], ['TN-1038', 'refer']]) {
    await api.role('assistant');
    let c = await fresh(api, example);
    c = await api.act(c, 'extract');
    c = await api.act(c, 'prepare');
    assert.equal(c.recommendation.action, outcome, JSON.stringify(c.assessment));
    c = await api.act(c, 'ready');
    await api.role('underwriter');
    c = await api.act(c, 'decision', { action: outcome, reason: 'Verified decision path for this synthetic rule.' });
    assert.equal(c.decision.action, outcome);
  }
});

test('a provider failure is recorded and retry retains the case and original documents', async t => {
  const { env, close } = environment();
  t.after(close);
  const api = client(env);
  let c = await fresh(api, 'TN-1041');
  env.INFERENCE_FETCH = async () => new Response('Unavailable', { status: 503 });
  c = await api.act(c, 'extract');
  assert.equal(c.run.status, 'failed');
  assert.equal(c.documents.length, 4);
  assert.equal(c.recommendation, null);
  env.INFERENCE_FETCH = deterministicProvider;
  c = await api.act(c, 'extract');
  assert.equal(c.run.status, 'succeeded');
  assert.equal(c.documents.length, 4);
  assert.equal(c.events.filter(event => event.type === 'Agent run failed').length, 1);
});

test('the web model requires no API key, binds results to a single case revision, and preserves authority', async t => {
  const { env, close } = environment();
  t.after(close);
  delete env.OPENAI_API_KEY;
  const api = client(env);
  const session = await api.call('/api/session');
  assert.equal(session.model.mode, 'browser');

  let c = await fresh(api, 'TN-1042');
  c = await api.act(c, 'extract');
  assert.equal(c.browserTask.stage, 'extract');
  const source = c.browserTask.sources.find(item => item.text.includes('Business activity'));
  assert(source);
  await api.act(c, 'browser-result', { runId: 'different-run', result: { facts: [] } }, 409);
  c = await api.act(c, 'browser-result', {
    runId: c.browserTask.id,
    result: { facts: [
      { field: 'industry', sourceId: source.id, value: 'Wholesale distribution' },
      { field: 'state', sourceId: source.id, value: 'CA' },
    ] },
  });
  assert.equal(c.extraction.provider, 'On-device');
  assert.equal(c.assessment.facts.state.value, 'IL');
  assert.equal(c.assessment.facts.tiv.state, 'conflict');
  const preparing = await api.act(c, 'prepare');
  assert.equal(preparing.browserTask.stage, 'prepare');
  c = await api.act(preparing, 'browser-result', {
    runId: preparing.browserTask.id,
    result: { action: 'quote', summary: 'Two values need reconciliation.', followUp: 'Please confirm the current insured value.' },
  });
  assert.equal(c.recommendation.action, 'review');
  assert.equal(c.recommendation.provider, 'On-device');
});

test('a reviewer code protects both the API and the sample files', async t => {
  const { env, close } = environment();
  t.after(close);
  env.DEMO_CODE = 'test-reviewer-code';
  const api = client(env);
  assert.equal((await api.call('/api/session')).locked, true);
  await api.call('/samples/manifest.json', undefined, 401);
  await api.call('/api/session', { code: 'incorrect' }, 401);
  await api.call('/api/session', { code: env.DEMO_CODE });
  const samples = await api.call('/samples/manifest.json');
  assert.equal(samples.length, 5);
  assert.equal((await api.call('/api/cases')).length, 5);
});
