const encoder = new TextEncoder();
const WEEK = 7 * 24 * 60 * 60;
const cookieName = 'tarnfield_review';

let activeKey;
let activeStore;
let activeSecret;
async function persistentSecret(db) {
  if (!db) throw new Error('Session signing requires persistent storage.');
  const select = () => db.prepare("SELECT value FROM runtime_settings WHERE name = 'session_secret'").bind().first();
  const existing = await select();
  if (existing?.value) return existing.value;
  const random = hex(crypto.getRandomValues(new Uint8Array(32)));
  await db.prepare("INSERT OR IGNORE INTO runtime_settings (name, value) VALUES ('session_secret', ?)").bind(random).run();
  const row = await select();
  if (!row?.value) throw new Error('Session signing could not be initialized.');
  return row.value;
}

async function key(env) {
  const configured = env.SESSION_SECRET;
  if (configured && configured.length < 32) throw new Error('Session signing needs a longer configured secret.');
  if (!activeKey || activeStore !== env.DB || activeSecret !== configured) {
    activeStore = env.DB;
    activeSecret = configured;
    activeKey = (async () => crypto.subtle.importKey('raw', encoder.encode(configured || await persistentSecret(env.DB)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']))();
    activeKey.catch(() => { activeKey = undefined; });
  }
  return activeKey;
}

const hex = buffer => [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, '0')).join('');
const unhex = string => Uint8Array.from(string.match(/.{2}/g) ?? [], piece => Number.parseInt(piece, 16));
export function newSession() {
  return { workspace: crypto.randomUUID(), role: 'assistant', expires: Math.floor(Date.now() / 1000) + 2 * WEEK };
}

export async function setSession(env, request, session) {
  const payload = btoa(JSON.stringify(session));
  const signature = hex(await crypto.subtle.sign('HMAC', await key(env), encoder.encode(payload)));
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return cookieName + '=' + payload + '.' + signature + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + (2 * WEEK) + secure;
}

export async function readSession(env, request) {
  const token = request.headers.get('cookie')?.split(/;\s*/).find(candidate => candidate.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  if (!token || token.length > 450) return null;
  const [payload, signature] = token.split('.');
  if (!payload || !/^[0-9a-f]{64}$/.test(signature ?? '')) return null;
  try {
    const valid = await crypto.subtle.verify('HMAC', await key(env), unhex(signature), encoder.encode(payload));
    if (!valid) return null;
    const session = JSON.parse(atob(payload));
    return /^[0-9a-f-]{36}$/.test(session.workspace) && ['assistant', 'underwriter'].includes(session.role)
      && session.expires > Date.now() / 1000 ? session : null;
  } catch { return null; }
}
