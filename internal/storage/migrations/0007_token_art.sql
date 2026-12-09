-- Starter art for tokens: the name of a silhouette bundled with the
-- application (web/public/tokens/<art>.svg), drawn on the token's coloured
-- disc. A token shows starter art or a library image, never both. The server
-- accepts only names from its list of bundled silhouettes. Existing tokens
-- keep NULL (no starter art), so no data changes.
ALTER TABLE tokens ADD COLUMN art TEXT
    CHECK (art IS NULL OR (length(art) BETWEEN 1 AND 32 AND asset_id IS NULL));
