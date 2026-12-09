-- Fix oauthClient clientSecret column to allow NULL values (CIMD clients don't have client_secret)
-- This migration should be run after the initial schema creation

CREATE TABLE IF NOT EXISTS oauthClient_fixed (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  clientId TEXT NOT NULL UNIQUE,
  clientSecret TEXT, -- CIMD clients (e.g., Claude) don't have client_secret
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
  requirePKCE INTEGER NOT NULL DEFAULT 1,
  dpopBoundAccessTokens INTEGER NOT NULL DEFAULT 0,
  referenceId TEXT,
  metadata TEXT,
  scopes TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updatedAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

DROP TABLE oauthClient;

ALTER TABLE oauthClient_fixed RENAME TO oauthClient;