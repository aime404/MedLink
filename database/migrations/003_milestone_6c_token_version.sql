-- MEDLINK Milestone 6C — Phase 4 Subset: Persistent JWT Token Version
-- Target: medlink_test ONLY (isolated staging/test database)
-- Adds `users.token_version` (`INT(11) NOT NULL DEFAULT 1`) to support persistent,
-- cross-restart and multi-instance JWT invalidation alongside `revoked_tokens`.

ALTER TABLE `users`
  ADD COLUMN `token_version` INT(11) NOT NULL DEFAULT 1 AFTER `is_active`;
