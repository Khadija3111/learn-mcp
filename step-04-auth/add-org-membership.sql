-- Add org membership for the one existing user only
-- Run: npx wrangler d1 execute learn-mcp-step-04 --local --command="<sql>"
-- Do NOT run with --remote until approved.

-- Block 1: Create org for the specific user SraWKOek65pGkJwJN25rA8b5k3uVgU5k
INSERT OR IGNORE INTO organization (id, name, slug, createdAt, updatedAt)
SELECT 'org-' || u.id, u.email, 'company-' || lower(u.id),
       CAST(strftime('%s','now') AS INTEGER), CAST(strftime('%s','now') AS INTEGER)
FROM "user" u
WHERE u.id = 'SraWKOek65pGkJwJN25rA8b5k3uVgU5k'
  AND NOT EXISTS (SELECT 1 FROM member m WHERE m.userId = u.id);

INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt, updatedAt)
SELECT 'mem-' || u.id, 'org-' || u.id, u.id, 'admin',
       CAST(strftime('%s','now') AS INTEGER), CAST(strftime('%s','now') AS INTEGER)
FROM "user" u
WHERE u.id = 'SraWKOek65pGkJwJN25rA8b5k3uVgU5k'
  AND NOT EXISTS (SELECT 1 FROM member m WHERE m.userId = u.id);

UPDATE session
SET activeOrganizationId = (SELECT m.organizationId FROM member m WHERE m.userId = session.userId LIMIT 1)
WHERE activeOrganizationId IS NULL
  AND userId = 'SraWKOek65pGkJwJN25rA8b5k3uVgU5k'
  AND EXISTS (SELECT 1 FROM member m WHERE m.userId = session.userId);