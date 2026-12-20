DROP TABLE IF EXISTS entry_details;
--> statement-breakpoint
DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE quotes (
  symbol TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price REAL,
  change REAL,
  change_percent REAL,
  high REAL,
  low REAL,
  currency TEXT,
  market_status TEXT,
  as_of TEXT,
  source_url TEXT,
  history_json TEXT,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE intel (
  id INTEGER PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
