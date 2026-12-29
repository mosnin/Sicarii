-- One anonymous synthetic observation per stage and quarter hour.
-- Sample times are UTC milliseconds. A missed slot stays missing.
CREATE TABLE IF NOT EXISTS scalar_service_samples (
    stage TEXT NOT NULL CHECK(stage IN ('live', 'preview')),
    slot INTEGER NOT NULL CHECK(slot >= 0 AND slot % 900000 = 420000),
    measured INTEGER NOT NULL CHECK(measured >= slot AND measured < slot + 120000),
    readings TEXT NOT NULL CHECK(length(readings) <= 1024 AND json_valid(readings) AND json_array_length(readings) = 6),
    PRIMARY KEY(stage, slot)
) WITHOUT ROWID;
