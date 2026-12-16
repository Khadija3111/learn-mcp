-- Migration number: 0001 	 2026-12-14T18:55:51.760Z

-- Better Auth core tables
CREATE TABLE "user" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL UNIQUE,
    "emailVerified" INTEGER NOT NULL DEFAULT 0,
    "image" TEXT,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "updatedAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE TABLE "session" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "expiresAt" INTEGER NOT NULL,
    "token" TEXT NOT NULL UNIQUE,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "updatedAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    "activeOrganizationId" TEXT
);

CREATE TABLE "account" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" INTEGER,
    "refreshTokenExpiresAt" INTEGER,
    "scope" TEXT,
    "password" TEXT,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "updatedAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE TABLE "verification" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" INTEGER NOT NULL,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "updatedAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

-- Organization plugin tables
CREATE TABLE "organization" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT UNIQUE,
    "logo" TEXT,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "updatedAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "metadata" TEXT
);

CREATE TABLE "member" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "organizationId" TEXT NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
    "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    "role" TEXT NOT NULL DEFAULT 'member',
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "updatedAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    UNIQUE("organizationId", "userId")
);

CREATE TABLE "invitation" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "organizationId" TEXT NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'member',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "expiresAt" INTEGER NOT NULL,
    "inviterId" TEXT REFERENCES "user"("id") ON DELETE SET NULL,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "updatedAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

-- OAuth tables (MCP plugin)
CREATE TABLE "oauthClient" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "clientId" TEXT NOT NULL UNIQUE,
    "clientSecret" TEXT,
    "clientDiscoveryId" TEXT,
    "disabled" INTEGER NOT NULL DEFAULT 0,
    "skipConsent" INTEGER NOT NULL DEFAULT 0,
    "enableEndSession" INTEGER NOT NULL DEFAULT 0,
    "subjectType" TEXT,
    "clientCredentialsScopes" TEXT,
    "userId" TEXT,
    "uri" TEXT,
    "icon" TEXT,
    "contacts" TEXT,
    "tos" TEXT,
    "policy" TEXT,
    "softwareId" TEXT,
    "softwareVersion" TEXT,
    "softwareStatement" TEXT,
    "redirectUris" TEXT NOT NULL,
    "postLogoutRedirectUris" TEXT,
    "backchannelLogoutUri" TEXT,
    "backchannelLogoutSessionRequired" INTEGER NOT NULL DEFAULT 0,
    "tokenEndpointAuthMethod" TEXT,
    "applicationType" TEXT,
    "jwks" TEXT,
    "jwksUri" TEXT,
    "grantTypes" TEXT,
    "responseTypes" TEXT,
    "requirePKCE" INTEGER NOT NULL DEFAULT 1,
    "dpopBoundAccessTokens" INTEGER NOT NULL DEFAULT 0,
    "referenceId" TEXT,
    "metadata" TEXT,
    "scopes" TEXT,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "updatedAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE TABLE "oauthResource" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "identifier" TEXT NOT NULL UNIQUE,
    "name" TEXT NOT NULL,
    "accessTokenTtl" INTEGER,
    "refreshTokenTtl" INTEGER,
    "signingAlgorithm" TEXT,
    "signingKeyId" TEXT,
    "allowedScopes" TEXT,
    "customClaims" TEXT,
    "dpopBoundAccessTokensRequired" INTEGER NOT NULL DEFAULT 0,
    "disabled" INTEGER NOT NULL DEFAULT 0,
    "policyVersion" INTEGER NOT NULL DEFAULT 1,
    "metadata" TEXT,
    "resourceId" TEXT,
    "scopes" TEXT,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "updatedAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE TABLE "oauthClientResource" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "clientId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "metadata" TEXT,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE TABLE "oauthAccessToken" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "token" TEXT NOT NULL UNIQUE,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "scope" TEXT,
    "sessionId" TEXT,
    "referenceId" TEXT,
    "authorizationCodeId" TEXT,
    "resources" TEXT,
    "requestedUserInfoClaims" TEXT,
    "refreshId" TEXT,
    "revoked" INTEGER NOT NULL DEFAULT 0,
    "confirmation" TEXT,
    "scopes" TEXT,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "expiresAt" INTEGER NOT NULL
);

CREATE TABLE "oauthRefreshToken" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "token" TEXT NOT NULL UNIQUE,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "scope" TEXT,
    "sessionId" TEXT,
    "referenceId" TEXT,
    "authorizationCodeId" TEXT,
    "resources" TEXT,
    "requestedUserInfoClaims" TEXT,
    "revoked" INTEGER NOT NULL DEFAULT 0,
    "rotatedAt" INTEGER,
    "rotationReplayResponse" TEXT,
    "rotationReplayExpiresAt" INTEGER,
    "authTime" INTEGER,
    "confirmation" TEXT,
    "scopes" TEXT,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "expiresAt" INTEGER NOT NULL
);

CREATE TABLE "oauthConsent" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "scopes" TEXT NOT NULL,
    "referenceId" TEXT,
    "resources" TEXT,
    "updatedAt" INTEGER,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "expiresAt" INTEGER
);

CREATE TABLE "oauthClientAssertion" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "clientId" TEXT,
    "assertion" TEXT,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "expiresAt" INTEGER
);

CREATE TABLE "oauthAuthorizationCode" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "code" TEXT NOT NULL UNIQUE,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "scope" TEXT,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT,
    "codeChallengeMethod" TEXT,
    "resources" TEXT,
    "requestedUserInfoClaims" TEXT,
    "expiresAt" INTEGER NOT NULL,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE TABLE "jwks" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "kid" TEXT,
    "publicKey" TEXT,
    "use" TEXT,
    "algorithm" TEXT,
    "privateKey" TEXT,
    "expiresAt" INTEGER,
    "alg" TEXT,
    "crv" TEXT,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "updatedAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE TABLE "organizationRole" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "organizationId" TEXT NOT NULL UNIQUE,
    "name" TEXT,
    "role" TEXT,
    "defaultRole" TEXT NOT NULL DEFAULT 'member',
    "permission" TEXT,
    "createdAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
    "updatedAt" INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

-- Indexes
CREATE INDEX "session_userId_idx" ON "session"("userId");
CREATE INDEX "account_userId_idx" ON "account"("userId");
CREATE INDEX "verification_identifier_idx" ON "verification"("identifier");
CREATE INDEX "member_org_user_idx" ON "member"("organizationId", "userId");