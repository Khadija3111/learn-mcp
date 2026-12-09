-- =====================================
-- Step 04 Auth - Better Auth Tables (Complete Schema)
-- Database: Cloudflare D1 (SQLite)
-- =====================================

-- User table
CREATE TABLE IF NOT EXISTS user (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  emailVerified INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updatedAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

-- Session table with activeOrganizationId
CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY NOT NULL,
  expiresAt INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updatedAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  ipAddress TEXT,
  userAgent TEXT,
  userId TEXT NOT NULL,
  activeOrganizationId TEXT,
  FOREIGN KEY (userId) REFERENCES user(id) ON DELETE CASCADE
);

-- Account table
CREATE TABLE IF NOT EXISTS account (
  id TEXT PRIMARY KEY NOT NULL,
  accountId TEXT NOT NULL,
  providerId TEXT NOT NULL,
  userId TEXT NOT NULL,
  accessToken TEXT,
  refreshToken TEXT,
  idToken TEXT,
  accessTokenExpiresAt INTEGER,
  refreshTokenExpiresAt INTEGER,
  scope TEXT,
  password TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updatedAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (userId) REFERENCES user(id) ON DELETE CASCADE
);

-- Verification table
CREATE TABLE IF NOT EXISTS verification (
  id TEXT PRIMARY KEY NOT NULL,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expiresAt INTEGER NOT NULL,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updatedAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

-- Organization table
CREATE TABLE IF NOT EXISTS organization (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  slug TEXT UNIQUE,
  logo TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updatedAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  metadata TEXT
);

-- Member table
CREATE TABLE IF NOT EXISTS member (
  id TEXT PRIMARY KEY NOT NULL,
  organizationId TEXT NOT NULL,
  userId TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updatedAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (organizationId) REFERENCES organization(id) ON DELETE CASCADE,
  FOREIGN KEY (userId) REFERENCES user(id) ON DELETE CASCADE
);

-- Invitation table
CREATE TABLE IF NOT EXISTS invitation (
  id TEXT PRIMARY KEY NOT NULL,
  organizationId TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  status TEXT NOT NULL DEFAULT 'pending',
  expiresAt INTEGER NOT NULL,
  inviterId TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updatedAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (organizationId) REFERENCES organization(id) ON DELETE CASCADE,
  FOREIGN KEY (inviterId) REFERENCES user(id) ON DELETE SET NULL
);

-- OAuth Client (matching Better Auth expectations)
CREATE TABLE IF NOT EXISTS oauthClient (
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

-- OAuth Resource (matching Better Auth expectations)
CREATE TABLE IF NOT EXISTS oauthResource (
  id TEXT PRIMARY KEY NOT NULL,
  identifier TEXT NOT NULL UNIQUE,
  resourceId TEXT UNIQUE,
  name TEXT NOT NULL,
  accessTokenTtl INTEGER,
  refreshTokenTtl INTEGER,
  signingAlgorithm TEXT,
  signingKeyId TEXT,
  allowedScopes TEXT,
  customClaims TEXT,
  dpopBoundAccessTokensRequired INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  policyVersion INTEGER NOT NULL DEFAULT 1,
  metadata TEXT,
  scopes TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updatedAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

-- The oauth-provider will seed the MCP resource automatically on first access.
-- Do NOT pre-seed here - the provider handles this and needs to manage the resource record.

-- OAuth Client Resource junction table
CREATE TABLE IF NOT EXISTS oauthClientResource (
  id TEXT PRIMARY KEY NOT NULL,
  clientId TEXT NOT NULL,
  resourceId TEXT NOT NULL,
  metadata TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

-- OAuth Access Token
CREATE TABLE IF NOT EXISTS oauthAccessToken (
  id TEXT PRIMARY KEY NOT NULL,
  token TEXT NOT NULL UNIQUE,
  userId TEXT NOT NULL,
  clientId TEXT NOT NULL,
  scope TEXT,
  sessionId TEXT,
  referenceId TEXT,
  authorizationCodeId TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  refreshId TEXT,
  revoked INTEGER NOT NULL DEFAULT 0,
  confirmation TEXT,
  scopes TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  expiresAt INTEGER NOT NULL
);

-- OAuth Refresh Token
CREATE TABLE IF NOT EXISTS oauthRefreshToken (
  id TEXT PRIMARY KEY NOT NULL,
  token TEXT NOT NULL UNIQUE,
  userId TEXT NOT NULL,
  clientId TEXT NOT NULL,
  scope TEXT,
  sessionId TEXT,
  referenceId TEXT,
  authorizationCodeId TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  revoked INTEGER NOT NULL DEFAULT 0,
  rotatedAt INTEGER,
  rotationReplayResponse TEXT,
  rotationReplayExpiresAt INTEGER,
  authTime INTEGER,
  confirmation TEXT,
  scopes TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  expiresAt INTEGER NOT NULL
);

-- OAuth Consent
CREATE TABLE IF NOT EXISTS oauthConsent (
  id TEXT PRIMARY KEY NOT NULL,
  userId TEXT NOT NULL,
  clientId TEXT NOT NULL,
  scopes TEXT NOT NULL,
  referenceId TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  updatedAt INTEGER,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  expiresAt INTEGER
);

-- OAuth Client Assertion
CREATE TABLE IF NOT EXISTS oauthClientAssertion (
  id TEXT PRIMARY KEY NOT NULL,
  clientId TEXT,
  assertion TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  expiresAt INTEGER
);

-- OAuth Authorization Code table - required by @better-auth/oauth-provider
CREATE TABLE IF NOT EXISTS oauthAuthorizationCode (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  clientId TEXT NOT NULL,
  userId TEXT NOT NULL,
  scope TEXT,
  redirectUri TEXT NOT NULL,
  codeChallenge TEXT,
  codeChallengeMethod TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  expiresAt INTEGER NOT NULL,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

-- JWK Set table
CREATE TABLE IF NOT EXISTS jwks (
  id TEXT PRIMARY KEY NOT NULL,
  kid TEXT,
  publicKey TEXT,
  use TEXT,
  algorithm TEXT,
  privateKey TEXT,
  expiresAt INTEGER,
  alg TEXT,
  crv TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updatedAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

-- Organization Role table
CREATE TABLE IF NOT EXISTS organizationRole (
  id TEXT PRIMARY KEY NOT NULL,
  organizationId TEXT NOT NULL UNIQUE,
  name TEXT,
  role TEXT,
  defaultRole TEXT NOT NULL DEFAULT 'member',
  permission TEXT,
  createdAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updatedAt INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

-- =====================================
-- Indexes
-- =====================================

CREATE INDEX IF NOT EXISTS idx_session_userId ON session(userId);
CREATE INDEX IF NOT EXISTS idx_account_userId ON account(userId);
CREATE INDEX IF NOT EXISTS idx_user_email ON user(email);
CREATE INDEX IF NOT EXISTS idx_member_org_user ON member(organizationId, userId);
CREATE INDEX IF NOT EXISTS idx_member_user ON member(userId);
CREATE INDEX IF NOT EXISTS idx_invitation_org ON invitation(organizationId);
CREATE INDEX IF NOT EXISTS idx_oauthAccessToken_userId ON oauthAccessToken(userId);
CREATE INDEX IF NOT EXISTS idx_oauthRefreshToken_userId ON oauthRefreshToken(userId);
CREATE INDEX IF NOT EXISTS idx_oauthConsent_userId ON oauthConsent(userId);
CREATE INDEX IF NOT EXISTS idx_jwks_kid ON jwks(kid);
CREATE INDEX IF NOT EXISTS idx_organizationRole_orgId ON organizationRole(organizationId);