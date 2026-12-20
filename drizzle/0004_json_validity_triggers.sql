CREATE TRIGGER IF NOT EXISTS quotes_history_json_valid_insert
BEFORE INSERT ON quotes
WHEN NEW.history_json IS NOT NULL AND NOT json_valid(NEW.history_json)
BEGIN
  SELECT RAISE(ABORT, 'quotes.history_json must be valid JSON');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS quotes_history_json_valid_update
BEFORE UPDATE OF history_json ON quotes
WHEN NEW.history_json IS NOT NULL AND NOT json_valid(NEW.history_json)
BEGIN
  SELECT RAISE(ABORT, 'quotes.history_json must be valid JSON');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS intel_payload_json_valid_insert
BEFORE INSERT ON intel
WHEN NOT json_valid(NEW.payload_json)
BEGIN
  SELECT RAISE(ABORT, 'intel.payload_json must be valid JSON');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS intel_payload_json_valid_update
BEFORE UPDATE OF payload_json ON intel
WHEN NOT json_valid(NEW.payload_json)
BEGIN
  SELECT RAISE(ABORT, 'intel.payload_json must be valid JSON');
END;
