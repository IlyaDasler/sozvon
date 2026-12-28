ALTER TABLE sovon_preferences ADD COLUMN tour_seen INTEGER NOT NULL DEFAULT 0 CHECK(tour_seen IN (0,1));
