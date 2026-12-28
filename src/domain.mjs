export const ACTORS = {
  assistant: { id: 'assistant-nora', name: 'Nora Bennett', title: 'Underwriting assistant' },
  underwriter: { id: 'underwriter-jamie', name: 'Jamie Chen', title: 'Underwriter' },
};

export const FIELDS = {
  insured: 'Named insured',
  industry: 'Business activity',
  state: 'Operating state',
  building: 'Building type',
  tiv: 'Total insured value',
  claims: 'Claims history',
};

export const GUIDE = {
  version: 'Tarnfield demo 1.0',
  standardAuthority: 10_000_000,
  hardExclusion: { id: 'APP-STATE-01', state: 'FL', label: 'Florida locations excluded under the synthetic guide' },
  referralBuilding: { id: 'APP-BUILD-01', building: 'frame', label: 'Frame construction requires guide exception review' },
  industries: ['wholesale distribution', 'light manufacturing', 'professional services', 'warehousing'],
  states: ['IL', 'OH', 'PA', 'VA', 'NC', 'IN'],
};

export const money = value => Number.isFinite(value)
  ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value)
  : 'Unknown';

export function amountFrom(value) {
  const source = String(value ?? '').trim().replace(/,/g, '');
  const match = /^(?:USD\s*)?\$?\s*(\d+(?:\.\d{1,2})?)\s*(million|m|thousand|k)?$/i.exec(source);
  if (!match) return null;
  const multiplier = { m: 1e6, million: 1e6, k: 1e3, thousand: 1e3 };
  const result = Number(match[1]) * (multiplier[match[2]?.toLowerCase()] ?? 1);
  return Number.isSafeInteger(result) && result > 0 && result <= 10_000_000_000 ? result : null;
}

const STATE_NAMES = {
  ILLINOIS: 'IL', OHIO: 'OH', PENNSYLVANIA: 'PA', VIRGINIA: 'VA', FLORIDA: 'FL',
  INDIANA: 'IN', 'NORTH CAROLINA': 'NC', MICHIGAN: 'MI', GEORGIA: 'GA', TEXAS: 'TX',
  WISCONSIN: 'WI', CALIFORNIA: 'CA', 'NEW YORK': 'NY', 'NEW JERSEY': 'NJ',
};

export function normalized(field, value) {
  const clean = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (field === 'tiv') return amountFrom(clean);
  if (field === 'state') return STATE_NAMES[clean.toUpperCase()] ?? (/^[A-Z]{2}$/i.test(clean) ? clean.toUpperCase() : null);
  return clean || null;
}

export function sourceSupports(field, value, source) {
  if (!source) return false;
  if (field === 'tiv') {
    return (source.text.match(/(?:\$\s*)?\b\d[\d,]*(?:\.\d+)?(?:\s*(?:million|thousand|m|k)\b)?/gi) ?? [])
      .some(candidate => amountFrom(candidate.trim()) === value);
  }
  const evidence = source.text.toLowerCase().replace(/\s+/g, ' ');
  const label = String(value).toLowerCase();
  if (field === 'state') {
    const stateName = Object.entries(STATE_NAMES).find(([, code]) => code === value)?.[0];
    return new RegExp('\\b' + label + '\\b', 'i').test(evidence)
      || Boolean(stateName && evidence.includes(stateName.toLowerCase()));
  }
  return evidence.includes(label);
}

export function makeCase({ id, label, broker, coverages, documents = [], now = new Date().toISOString(), example = null }) {
  return {
    id, label, broker, coverages, documents, example, createdAt: now, updatedAt: now, revision: 0,
    packetVersion: 1, status: 'new', sources: [], candidates: [], confirmed: {},
    extraction: null, recommendation: null, run: null, decision: null, events: [],
  };
}

export function event(c, actor, type, detail, data) {
  c.events.push({ id: crypto.randomUUID(), at: new Date().toISOString(), actor, type, detail, data });
}

export function addDocuments(c, documents, actor) {
  c.documents.push(...documents);
  c.packetVersion += 1;
  c.status = 'new';
  c.run = null;
  event(c, actor, 'Evidence added', documents.map(document => document.name).join(', '), {
    packetVersion: c.packetVersion, documentIds: documents.map(document => document.id),
  });
}

export function collectCandidates(reply, sources) {
  const sourceMap = new Map(sources.map(source => [source.id, source]));
  const candidates = [];
  function add(field, rawValue, sourceId) {
    const value = normalized(field, rawValue);
    if (!value || !Object.hasOwn(FIELDS, field) || !sourceSupports(field, value, sourceMap.get(sourceId))) return;
    if (!candidates.some(entry => entry.field === field && entry.value === value && entry.sourceId === sourceId)) {
      candidates.push({ field, value, sourceId });
    }
  }
  for (const item of reply.facts) add(item.field, item.value, item.sourceId);
  const explicitLabels = {
    insured: 'Named insured', industry: 'Business activity', state: 'Operating state',
    building: 'Building type', claims: 'Claims history',
  };
  for (const source of sources) {
    for (const [field, label] of Object.entries(explicitLabels)) {
      const match = new RegExp('(?:^|\\n)\\s*' + label + ' *: *([^\\n]+)', 'i').exec(source.text);
      if (match && !/^(?:unknown|missing|n\/a|none provided)$/i.test(match[1].trim())) add(field, match[1], source.id);
    }
    const labels = /(?:total insured value|total insurable value|\bTIV\b)\s*(?:[:|=]|is)\s*(\$?\s*\d[\d,]*(?:\.\d{1,2})?(?:\s*(?:million|thousand|m|k)\b)?)/gi;
    for (const match of source.text.matchAll(labels)) add('tiv', match[1], source.id);
  }
  return candidates;
}

export function viewFacts(c) {
  return Object.fromEntries(Object.keys(FIELDS).map(field => {
    const matches = c.candidates.filter(entry => entry.field === field);
    const values = [...new Set(matches.map(entry => typeof entry.value === 'string' ? entry.value.toLowerCase() : entry.value))];
    const verification = c.confirmed[field];
    if (verification?.packetVersion === c.packetVersion) {
      return [field, { state: 'confirmed', value: verification.value, sourceId: verification.sourceId, candidates: matches }];
    }
    if (values.length === 1) {
      return [field, { state: 'extracted', value: matches[0].value, sourceId: matches[0].sourceId, candidates: matches }];
    }
    return [field, { state: values.length ? 'conflict' : 'missing', value: null, sourceId: null, candidates: matches }];
  }));
}

export function assess(c) {
  const facts = viewFacts(c);
  const property = c.coverages.includes('property');
  const alerts = [];
  const rules = [];
  const blocker = (field, detail, coverage = 'submission') => alerts.push({ field, detail, coverage, severity: 'blocker' });
  const flag = (field, detail, coverage = 'submission') => alerts.push({ field, detail, coverage, severity: 'flag' });
  if (!facts.industry.value) blocker('industry', 'Business activity needs verification before applying the appetite guide.');
  if (!facts.state.value) blocker('state', 'Operating state needs verification before applying the appetite guide.');
  if (property && !facts.tiv.value) {
    blocker('tiv', facts.tiv.state === 'conflict' ? 'The packet contains conflicting insured values.' : 'An insured property value needs verification.', 'property');
  }
  if (property && !facts.building.value) flag('building', 'Building details are incomplete.', 'property');
  if (!facts.claims.value) flag('claims', 'Claims history is unknown.');
  const tiv = facts.tiv.value;
  if (property && tiv !== null) {
    rules.push({
      id: 'AUTH-TIV-01', sourceId: facts.tiv.sourceId, severity: tiv > GUIDE.standardAuthority ? 'refer' : 'pass',
      label: tiv > GUIDE.standardAuthority ? 'Above standard underwriting authority' : 'Within standard underwriting authority',
      detail: money(tiv) + ' against a ' + money(GUIDE.standardAuthority) + ' inclusive limit.',
    });
  }
  const state = facts.state.value;
  if (state) {
    const excluded = state === GUIDE.hardExclusion.state;
    const accepted = GUIDE.states.includes(state);
    rules.push({
      id: GUIDE.hardExclusion.id, sourceId: facts.state.sourceId,
      severity: excluded ? 'decline' : accepted ? 'pass' : 'refer',
      label: excluded ? GUIDE.hardExclusion.label : accepted ? 'Operating state within guide' : 'Operating state needs exception review',
      detail: state + ' · Synthetic state appetite rule',
    });
  }
  if (facts.industry.value) {
    const supported = GUIDE.industries.includes(facts.industry.value.toLowerCase());
    rules.push({
      id: 'APP-IND-01', sourceId: facts.industry.sourceId, severity: supported ? 'pass' : 'refer',
      label: supported ? 'Business activity within guide' : 'Business activity needs exception review', detail: facts.industry.value,
    });
  }
  if (property && facts.building.value?.toLowerCase() === GUIDE.referralBuilding.building) {
    rules.push({ ...GUIDE.referralBuilding, sourceId: facts.building.sourceId, severity: 'refer', detail: facts.building.value });
  }
  const hold = alerts.some(alert => alert.severity === 'blocker');
  const requiredReferral = rules.some(rule => rule.severity === 'refer');
  const action = requiredReferral ? 'refer' : hold ? 'review' : rules.some(rule => rule.severity === 'decline') ? 'decline' : 'quote';
  return { facts, alerts, rules, action, hold, requiredReferral, guide: GUIDE.version };
}

export function eligibility(c) {
  const assessment = assess(c);
  const current = c.recommendation
    && c.recommendation.packetVersion === c.packetVersion
    && c.recommendation.inputId === inputId(c)
    && c.recommendation.action === assessment.action;
  if (!current || c.decision || c.run?.status === 'running') return [];
  if (assessment.requiredReferral || assessment.hold || !['ready', 'review'].includes(c.status)) return ['refer'];
  if (c.status !== 'ready') return ['refer'];
  return assessment.action === 'quote' ? ['quote', 'refer']
    : assessment.action === 'decline' ? ['decline', 'refer']
    : ['refer'];
}

export function inputId(c) {
  return JSON.stringify([c.extraction?.id, Object.entries(c.confirmed).map(([field, item]) => [field, item.id])]);
}

export function caseView(c) {
  const assessment = assess(c);
  const { candidates, ...visible } = c;
  return {
    ...visible, assessment, permitted: eligibility(c),
    currentExtraction: c.extraction?.packetVersion === c.packetVersion,
    currentRecommendation: c.recommendation?.packetVersion === c.packetVersion && c.recommendation?.inputId === inputId(c),
  };
}

export function recordDecision(c, actor, action, reason) {
  if (!eligibility(c).includes(action)) return false;
  const assessment = assess(c);
  c.decision = {
    id: crypto.randomUUID(), actor, action, reason, at: new Date().toISOString(),
    packetVersion: c.packetVersion, guide: assessment.guide,
    documentIds: c.documents.map(document => document.id), recommendation: c.recommendation,
    facts: assessment.facts, rules: assessment.rules,
  };
  c.status = action === 'refer' ? 'referred' : action === 'quote' ? 'quoted' : 'declined';
  event(c, actor, { quote: 'Quote recorded', decline: 'Decline recorded', refer: 'Referred to higher authority' }[action], reason, {
    decisionId: c.decision.id, packetVersion: c.packetVersion, recommendationId: c.recommendation.id,
  });
  return true;
}
