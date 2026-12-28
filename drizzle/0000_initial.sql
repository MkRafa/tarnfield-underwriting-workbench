CREATE TABLE IF NOT EXISTS cases (
  workspace TEXT NOT NULL,
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (workspace, id)
);

--> statement-breakpoint
CREATE TABLE IF NOT EXISTS documents (
  workspace TEXT NOT NULL,
  id TEXT NOT NULL,
  pdf_or_sheet BLOB NOT NULL,
  PRIMARY KEY (workspace, id)
);

--> statement-breakpoint
CREATE TABLE IF NOT EXISTS runtime_settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
