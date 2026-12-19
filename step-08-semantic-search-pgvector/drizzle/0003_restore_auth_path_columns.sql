-- Restore auth-path columns that step 6 had but the step-7 initial migration dropped.
-- oauthClient: requirePKCE and dpopBoundAccessTokens must be nullable (Better Auth sets
-- them to NULL in UPDATE ... RETURNING during the CIMD authorize flow).
-- oauthConsent: requestedUserInfoClaims is written by the oauth-provider plugin.
CREATE TABLE IF NOT EXISTS oauthClient_fixed (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  clientId TEXT NOT NULL UNIQUE,
  clientSecret TEXT,
  clientDiscoveryId TEXT,
  disabled INTEGER NOT NULL DEFAULT 0,
  skipConsent INTEGER NOT NULL DEFAULT 0,
  enableEndSession INTEGER NOT NULL DEFAULT 0,
  subjectType TEXT,
  clientCredentialsScopes TEXT,
  userId TEXT,
  uri TEXT,
  icon TEXT,
  contacts TEXT,
  tos TEXT,
  policy TEXT,
  softwareId TEXT,
  softwareVersion TEXT,
  softwareStatement TEXT,
  redirectUris TEXT NOT NULL,
  postLogoutRedirectUris TEXT,
  backchannelLogoutUri TEXT,
  backchannelLogoutSessionRequired INTEGER NOT NULL DEFAULT 0,
  tokenEndpointAuthMethod TEXT,
  applicationType TEXT,
  jwks TEXT,
  jwksUri TEXT,
  grantTypes TEXT,
  responseTypes TEXT,
  requirePKCE INTEGER DEFAULT 1,
  dpopBoundAccessTokens INTEGER DEFAULT 0,
  referenceId TEXT,
  metadata TEXT,
  scopes TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  updatedAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

INSERT INTO oauthClient_fixed SELECT * FROM oauthClient;

DROP TABLE oauthClient;

ALTER TABLE oauthClient_fixed RENAME TO oauthClient;

ALTER TABLE oauthConsent ADD COLUMN requestedUserInfoClaims TEXT;
