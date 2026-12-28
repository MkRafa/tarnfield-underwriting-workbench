import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const base = process.env.REHEARSAL_URL || 'http://127.0.0.1:4317';
let cookie = '';
async function request(path, input, expected = 200) {
  const multipart = input instanceof FormData;
  const response = await fetch(new URL(path, base), {
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(input !== undefined && !multipart ? { 'Content-Type': 'application/json' } : {}) },
    ...(input !== undefined ? { method: 'POST', body: multipart ? input : JSON.stringify(input) } : {}),
  });
  if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}
async function stage(c, op, data = {}, expected = 200) {
  const before = performance.now();
  const result = await request('/api/cases/' + c.id + '/' + op, { revision: c.revision, ...data }, expected);
  if (expected === 200 && ['extract', 'prepare'].includes(op)) {
    assert.equal(result.run.status, 'succeeded', result.run.message);
    console.log(c.id, op, (Math.round((performance.now() - before) / 100) / 10) + 's', result.extraction?.provider ?? result.recommendation?.provider);
  }
  return result;
}

const session = await request('/api/session');
const active = session.locked ? await request('/api/session', { code: process.env.REHEARSAL_CODE }) : session;
if (active.model?.mode === 'browser') {
  console.error('For the on-device model, rehearse in the browser. The CLI rehearsal uses Ollama or OpenAI.');
  process.exit(2);
}
await request('/api/cases');
const results = {};
const mixedFile = new URL('../public/samples/TN-1042/', import.meta.url);
const newPacket = new FormData();
newPacket.set('insured', 'Harborline Supply Co. rehearsal');
newPacket.set('broker', 'Mason & Field Brokerage');
newPacket.append('coverage', 'property');
newPacket.append('coverage', 'gl');
for (const name of ['Application.pdf', 'Location-schedule.xlsx', 'Broker-cover-note.pdf']) {
  newPacket.append('files', new Blob([await readFile(new URL(name, mixedFile))]), name);
}
let mixed = await request('/api/cases', newPacket, 201);
mixed = await stage(mixed, 'extract');
assert.equal(mixed.assessment.facts.tiv.state, 'conflict');
assert.deepEqual([...new Set(mixed.assessment.facts.tiv.candidates.map(item => item.value))].sort(), [10400000, 9800000]);
mixed = await stage(mixed, 'prepare');
assert.equal(mixed.recommendation.action, 'review');
assert(mixed.recommendation.followUp.length > 15);
mixed = await stage(mixed, 'follow-up');
const brokerReply = new FormData();
brokerReply.append('files', new Blob([await readFile(new URL('Broker-confirmation.pdf', mixedFile))]), 'Broker-confirmation.pdf');
mixed = await request('/api/cases/' + mixed.id + '/upload', brokerReply);
assert.equal(mixed.currentRecommendation, false);
mixed = await stage(mixed, 'extract');
const source = mixed.sources.find(item => item.document === 'Broker-confirmation.pdf');
assert(source, 'Broker confirmation retained as cited evidence');
mixed = await stage(mixed, 'confirm', {
  field: 'tiv', sourceId: source.id, value: '10400000', reason: 'Verified against the broker confirmation for the current location schedule.',
});
mixed = await stage(mixed, 'prepare');
assert.equal(mixed.recommendation.action, 'refer');
assert.equal(mixed.assessment.facts.tiv.value, 10400000);
mixed = await stage(mixed, 'ready');
mixed = await stage(mixed, 'handoff');
await stage(mixed, 'decision', { action: 'refer', reason: 'Confirmed value exceeds authority.' }, 403);
await request('/api/session', { role: 'underwriter' });
await stage(mixed, 'decision', { action: 'quote', reason: 'Authority limit check.' }, 409);
mixed = await stage(mixed, 'decision', { action: 'refer', reason: 'Broker confirmed $10.4M TIV, above standard authority. Refer for review of the combined property and general liability packet.' });
const replay = await request('/api/cases/' + mixed.id);
assert.equal(replay.decision.id, mixed.decision.id);
assert.equal(replay.decision.facts.tiv.value, 10400000);
assert.equal(replay.decision.actor.title, 'Underwriter');
results.mixed = { id: mixed.id, outcome: mixed.decision.action, events: mixed.events.length, source: source.document, provider: mixed.recommendation.provider, model: mixed.recommendation.model };
console.log('Mixed packet verified', JSON.stringify(results.mixed));

if (process.argv.includes('--all')) {
  for (const [example, outcome, reason] of [
    ['TN-1041', 'quote', 'Verified $10M inclusive authority and in-appetite Ohio property.'],
    ['TN-1040', 'decline', 'Verified Florida location triggers synthetic exclusion APP-STATE-01.'],
    ['TN-1038', 'refer', 'Frame construction requires an appetite exception referral.'],
  ]) {
    await request('/api/session', { role: 'assistant' });
    let c = await request('/api/fixtures', { example }, 201);
    c = await stage(c, 'extract');
    c = await stage(c, 'prepare');
    assert.equal(c.recommendation.action, outcome, JSON.stringify(c.assessment));
    c = await stage(c, 'ready');
    await request('/api/session', { role: 'underwriter' });
    c = await stage(c, 'decision', { action: outcome, reason });
    results[example] = { id: c.id, outcome: c.decision.action, tiv: c.decision.facts.tiv.value, events: c.events.length };
    console.log('Outcome verified', JSON.stringify(results[example]));
  }
}
await mkdir('.data', { recursive: true });
await writeFile('.data/rehearsal.json', JSON.stringify({ testedAt: new Date().toISOString(), results }, null, 2) + '\n');
