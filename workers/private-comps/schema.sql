-- Private store for licensed sold data (The Card API trial). Never copied to the public repo or site.
CREATE TABLE IF NOT EXISTS sales (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, pulled_at TEXT NOT NULL,
  source TEXT, market TEXT, date TEXT NOT NULL, price REAL NOT NULL, price_note TEXT, sale_type TEXT,
  title TEXT, url TEXT, player TEXT, year INTEGER, set_name TEXT, parallel TEXT, run INTEGER,
  grader TEXT, grade REAL, gk TEXT, cert TEXT
);
CREATE INDEX IF NOT EXISTS sales_card ON sales (player, year, set_name, parallel, gk);
CREATE INDEX IF NOT EXISTS sales_cert ON sales (cert);
CREATE INDEX IF NOT EXISTS sales_provider ON sales (provider, pulled_at);
-- Values derived from the private sales (indexes). Deletable with the sales.
CREATE TABLE IF NOT EXISTS index_values (
  provider TEXT NOT NULL, player TEXT NOT NULL, date TEXT NOT NULL, method TEXT NOT NULL, value REAL NOT NULL, computed_at TEXT NOT NULL,
  PRIMARY KEY (provider, player, date, method)
);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);

-- Cert lookups answered by the store (PSA Cert API), cached so a repeat costs no call. Not Card API data: purge leaves it.
CREATE TABLE IF NOT EXISTS certs (key TEXT PRIMARY KEY, data TEXT NOT NULL, not_found INTEGER NOT NULL DEFAULT 0, checked_at TEXT NOT NULL);

-- Price curves, mispriced list and scorecard (src/insights.js). Worked out from the private sales, so purge() clears them.
CREATE TABLE IF NOT EXISTS insights (kind TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, run TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (kind, key)) WITHOUT ROWID;
-- Values recorded before the sales they are judged on. Never updated.
CREATE TABLE IF NOT EXISTS predictions (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, model TEXT, rows TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS accuracy (date TEXT PRIMARY KEY, n INTEGER NOT NULL, data TEXT NOT NULL) WITHOUT ROWID;

-- Nightly derived results (grade and parallel ratios, per-player card values) built from the sales by
-- scripts/private-derived.mjs. Derived works, no individual sales; purged with Card API data unless keepDerived.
CREATE TABLE IF NOT EXISTS derived (key TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL);
