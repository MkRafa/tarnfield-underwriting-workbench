import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import app from '../dist/server/index.js';

mkdirSync('.data', { recursive: true });
const database = new DatabaseSync(process.env.SQLITE_PATH || '.data/tarnfield.sqlite');
database.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;');
database.exec(readFileSync(new URL('../drizzle/0000_initial.sql', import.meta.url), 'utf8'));

const db = { prepare(sql) {
  return { bind(...bindings) {
    const statement = database.prepare(sql);
    return {
      first: async () => statement.get(...bindings),
      all: async () => ({ results: statement.all(...bindings) }),
      run: async () => ({ meta: { changes: statement.run(...bindings).changes } }),
    };
  } };
} };
const env = { ...process.env, DB: db };
const port = Number(process.env.PORT || 4317);
const server = createServer(async (incoming, outgoing) => {
  try {
    const body = ['GET', 'HEAD'].includes(incoming.method) ? undefined : Readable.toWeb(incoming);
    const request = new Request('http://' + incoming.headers.host + incoming.url, {
      method: incoming.method, headers: incoming.headers, body, ...(body ? { duplex: 'half' } : {}),
    });
    const response = await app.fetch(request, env);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
    else outgoing.end();
  } catch (error) {
    console.error(error.message);
    if (!outgoing.headersSent) outgoing.writeHead(500);
    outgoing.end('Local server could not process the request.');
  }
});
server.listen(port, '127.0.0.1', () => console.log('Local workbench: http://127.0.0.1:' + port));
