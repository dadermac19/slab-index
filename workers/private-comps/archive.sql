-- Permanent sales archive (separate D1 database "slab-archive"). Nothing in the Card API trial purge touches it.
-- Holds only sales we may keep for good: the owner's own pasted/imported sales and sales people share with us.
-- Never The Card API rows (trial or license-bound) and never eBay listings (eBay API License §8.1(b)).
CREATE TABLE IF NOT EXISTS archive (
  id TEXT PRIMARY KEY,          -- origin + stable key (ebay item id, listing url hash, or content hash)
  origin TEXT NOT NULL,         -- 'owner-import' | 'community'
  added_at TEXT NOT NULL,       -- when it entered the archive
  source TEXT,                  -- where the sale was seen (130point, Goldin, PWCC, eBay sold page the owner pasted…)
  market TEXT, date TEXT NOT NULL, price REAL NOT NULL, title TEXT, url TEXT,
  player TEXT, year INTEGER, set_name TEXT, parallel TEXT, run INTEGER, grader TEXT, grade TEXT, gk TEXT, cert TEXT
);
CREATE INDEX IF NOT EXISTS archive_card ON archive (player, year, set_name, parallel, gk);
CREATE INDEX IF NOT EXISTS archive_cert ON archive (cert);
CREATE INDEX IF NOT EXISTS archive_date ON archive (date);
