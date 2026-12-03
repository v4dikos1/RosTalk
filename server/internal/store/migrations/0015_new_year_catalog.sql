CREATE TABLE ny_catalog (
    item_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    rarity TEXT NOT NULL CHECK (rarity IN ('common', 'rare', 'epic', 'legendary')),
    weight INTEGER NOT NULL CHECK (weight BETWEEN 0 AND 1000000),
    image BLOB,
    image_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX ny_catalog_image_hash ON ny_catalog(image_hash);
