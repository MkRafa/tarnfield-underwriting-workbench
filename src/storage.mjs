export function createStorage(db) {
  if (!db) throw new Error('Persistent storage is unavailable.');
  async function get(workspace, id) {
    const row = await db.prepare('SELECT payload FROM cases WHERE workspace = ? AND id = ?').bind(workspace, id).first();
    return row ? JSON.parse(row.payload) : null;
  }
  async function list(workspace) {
    const { results } = await db.prepare('SELECT payload FROM cases WHERE workspace = ?').bind(workspace).all();
    return results.map(row => JSON.parse(row.payload)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async function add(workspace, c) {
    await db.prepare('INSERT OR IGNORE INTO cases (workspace, id, revision, payload) VALUES (?, ?, 0, ?)')
      .bind(workspace, c.id, JSON.stringify(c)).run();
  }
  async function save(workspace, c) {
    const revision = c.revision;
    c.revision += 1;
    c.updatedAt = new Date().toISOString();
    const result = await db.prepare('UPDATE cases SET revision = ?, payload = ? WHERE workspace = ? AND id = ? AND revision = ?')
      .bind(c.revision, JSON.stringify(c), workspace, c.id, revision).run();
    return result.meta.changes === 1;
  }
  async function addDocument(workspace, id, bytes) {
    await db.prepare('INSERT INTO documents (workspace, id, pdf_or_sheet) VALUES (?, ?, ?)')
      .bind(workspace, id, bytes).run();
  }
  async function getDocument(workspace, id) {
    const row = await db.prepare('SELECT pdf_or_sheet FROM documents WHERE workspace = ? AND id = ?').bind(workspace, id).first();
    return row ? new Uint8Array(row.pdf_or_sheet) : null;
  }
  return { get, list, add, save, addDocument, getDocument };
}
