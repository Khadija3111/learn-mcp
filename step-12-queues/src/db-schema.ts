import { integer, text, sqliteTable, uniqueIndex } from "drizzle-orm/sqlite-core";

// Better Auth tables schema for Cloudflare D1 (SQLite)
export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("emailVerified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
});

export const session = sqliteTable("session", {
  id: text("id").primaryKey(),
  expiresAt: integer("expiresAt", { mode: "timestamp" }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
  ipAddress: text("ipAddress"),
  userAgent: text("userAgent"),
  userId: text("userId").notNull().references(() => user.id, { onDelete: "cascade" }),
  activeOrganizationId: text("activeOrganizationId"),
}, (table) => ({
  userIdIdx: uniqueIndex("session_userId_idx").on(table.userId),
}));

export const account = sqliteTable("account", {
  id: text("id").primaryKey(),
  accountId: text("accountId").notNull(),
  providerId: text("providerId").notNull(),
  userId: text("userId").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("accessToken"),
  refreshToken: text("refreshToken"),
  idToken: text("idToken"),
  accessTokenExpiresAt: integer("accessTokenExpiresAt", { mode: "timestamp" }),
  refreshTokenExpiresAt: integer("refreshTokenExpiresAt", { mode: "timestamp" }),
  scope: text("scope"),
  password: text("password"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
}, (table) => ({
  userIdIdx: uniqueIndex("account_userId_idx").on(table.userId),
}));

export const verification = sqliteTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: integer("expiresAt", { mode: "timestamp" }).notNull(),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
}, (table) => ({
  identifierIdx: uniqueIndex("verification_identifier_idx").on(table.identifier),
}));

// Organization plugin tables
export const organization = sqliteTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").unique(),
  logo: text("logo"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
  metadata: text("metadata"),
});

export const member = sqliteTable("member", {
  id: text("id").primaryKey(),
  organizationId: text("organizationId").notNull().references(() => organization.id, { onDelete: "cascade" }),
  userId: text("userId").notNull().references(() => user.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("member"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
}, (table) => ({
  orgUserIdx: uniqueIndex("member_org_user_idx").on(table.organizationId, table.userId),
}));

export const invitation = sqliteTable("invitation", {
  id: text("id").primaryKey(),
  organizationId: text("organizationId").notNull().references(() => organization.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role").notNull().default("member"),
  status: text("status").notNull().default("pending"),
  expiresAt: integer("expiresAt", { mode: "timestamp" }).notNull(),
  inviterId: text("inviterId").references(() => user.id, { onDelete: "set null" }),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
});

// OAuth tables (MCP plugin)
export const oauthClient = sqliteTable("oauthClient", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  clientId: text("clientId").notNull().unique(),
  clientSecret: text("clientSecret"),
  clientDiscoveryId: text("clientDiscoveryId"),
  disabled: integer("disabled", { mode: "boolean" }).notNull().default(false),
  skipConsent: integer("skipConsent", { mode: "boolean" }).notNull().default(false),
  enableEndSession: integer("enableEndSession", { mode: "boolean" }).notNull().default(false),
  subjectType: text("subjectType"),
  clientCredentialsScopes: text("clientCredentialsScopes"),
  userId: text("userId"),
  uri: text("uri"),
  icon: text("icon"),
  contacts: text("contacts"),
  tos: text("tos"),
  policy: text("policy"),
  softwareId: text("softwareId"),
  softwareVersion: text("softwareVersion"),
  softwareStatement: text("softwareStatement"),
  redirectUris: text("redirectUris").notNull(),
  postLogoutRedirectUris: text("postLogoutRedirectUris"),
  backchannelLogoutUri: text("backchannelLogoutUri"),
  backchannelLogoutSessionRequired: integer("backchannelLogoutSessionRequired", { mode: "boolean" }).notNull().default(false),
  tokenEndpointAuthMethod: text("tokenEndpointAuthMethod"),
  applicationType: text("applicationType"),
  jwks: text("jwks"),
  jwksUri: text("jwksUri"),
  grantTypes: text("grantTypes"),
  responseTypes: text("responseTypes"),
  requirePKCE: integer("requirePKCE", { mode: "boolean" }).notNull().default(true),
  dpopBoundAccessTokens: integer("dpopBoundAccessTokens", { mode: "boolean" }).notNull().default(false),
  referenceId: text("referenceId"),
  metadata: text("metadata"),
  scopes: text("scopes"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
});

export const oauthResource = sqliteTable("oauthResource", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("accessTokenTtl"),
  refreshTokenTtl: integer("refreshTokenTtl"),
  signingAlgorithm: text("signingAlgorithm"),
  signingKeyId: text("signingKeyId"),
  allowedScopes: text("allowedScopes"),
  customClaims: text("customClaims"),
  dpopBoundAccessTokensRequired: integer("dpopBoundAccessTokensRequired", { mode: "boolean" }).notNull().default(false),
  disabled: integer("disabled", { mode: "boolean" }).notNull().default(false),
  policyVersion: integer("policyVersion").notNull().default(1),
  metadata: text("metadata"),
  resourceId: text("resourceId"),
  scopes: text("scopes"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
});

export const oauthClientResource = sqliteTable("oauthClientResource", {
  id: text("id").primaryKey(),
  clientId: text("clientId").notNull(),
  resourceId: text("resourceId").notNull(),
  metadata: text("metadata"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
});

export const oauthAccessToken = sqliteTable("oauthAccessToken", {
  id: text("id").primaryKey(),
  token: text("token").notNull().unique(),
  userId: text("userId").notNull(),
  clientId: text("clientId").notNull(),
  scope: text("scope"),
  sessionId: text("sessionId"),
  referenceId: text("referenceId"),
  authorizationCodeId: text("authorizationCodeId"),
  resources: text("resources"),
  requestedUserInfoClaims: text("requestedUserInfoClaims"),
  refreshId: text("refreshId"),
  revoked: integer("revoked", { mode: "boolean" }).notNull().default(false),
  confirmation: text("confirmation"),
  scopes: text("scopes"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  expiresAt: integer("expiresAt", { mode: "timestamp" }).notNull(),
});

export const oauthRefreshToken = sqliteTable("oauthRefreshToken", {
  id: text("id").primaryKey(),
  token: text("token").notNull().unique(),
  userId: text("userId").notNull(),
  clientId: text("clientId").notNull(),
  scope: text("scope"),
  sessionId: text("sessionId"),
  referenceId: text("referenceId"),
  authorizationCodeId: text("authorizationCodeId"),
  resources: text("resources"),
  requestedUserInfoClaims: text("requestedUserInfoClaims"),
  revoked: integer("revoked", { mode: "boolean" }).notNull().default(false),
  rotatedAt: integer("rotatedAt", { mode: "timestamp" }),
  rotationReplayResponse: text("rotationReplayResponse"),
  rotationReplayExpiresAt: integer("rotationReplayExpiresAt", { mode: "timestamp" }),
  authTime: integer("authTime", { mode: "timestamp" }),
  confirmation: text("confirmation"),
  scopes: text("scopes"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  expiresAt: integer("expiresAt", { mode: "timestamp" }).notNull(),
});

export const oauthConsent = sqliteTable("oauthConsent", {
  id: text("id").primaryKey(),
  userId: text("userId").notNull(),
  clientId: text("clientId").notNull(),
  scopes: text("scopes").notNull(),
  referenceId: text("referenceId"),
  resources: text("resources"),
  requestedUserInfoClaims: text("requestedUserInfoClaims"),
  updatedAt: integer("updatedAt", { mode: "timestamp" }),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  expiresAt: integer("expiresAt", { mode: "timestamp" }),
});

export const oauthClientAssertion = sqliteTable("oauthClientAssertion", {
  id: text("id").primaryKey(),
  clientId: text("clientId"),
  assertion: text("assertion"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  expiresAt: integer("expiresAt", { mode: "timestamp" }),
});

export const oauthAuthorizationCode = sqliteTable("oauthAuthorizationCode", {
  id: text("id").primaryKey(),
  code: text("code").notNull().unique(),
  clientId: text("clientId").notNull(),
  userId: text("userId").notNull(),
  scope: text("scope"),
  redirectUri: text("redirectUri").notNull(),
  codeChallenge: text("codeChallenge"),
  codeChallengeMethod: text("codeChallengeMethod"),
  resources: text("resources"),
  requestedUserInfoClaims: text("requestedUserInfoClaims"),
  expiresAt: integer("expiresAt", { mode: "timestamp" }).notNull(),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
});

export const jwks = sqliteTable("jwks", {
  id: text("id").primaryKey(),
  kid: text("kid"),
  publicKey: text("publicKey"),
  use: text("use"),
  algorithm: text("algorithm"),
  privateKey: text("privateKey"),
  expiresAt: integer("expiresAt", { mode: "timestamp" }),
  alg: text("alg"),
  crv: text("crv"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull().$onUpdate(() => new Date()),
});

export const organizationRole = sqliteTable("organizationRole", {
  id: text("id").primaryKey(),
  organizationId: text("organizationId").notNull().unique(),
  name: text("name"),
  role: text("role"),
  defaultRole: text("defaultRole").notNull().default("member"),
  permission: text("permission"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
});

// Tenants table for multi-tenancy tier routing
export const tenants = sqliteTable("tenants", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull().unique(),
  tier: text("tier", { enum: ["shared", "enterprise"] }).notNull().default("shared"),
  databaseBinding: text("databaseBinding"),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdate(() => new Date()),
}, (table) => ({
  orgIdIdx: uniqueIndex("tenants_orgId_idx").on(table.orgId),
}));

export const schema = {
  user,
  session,
  account,
  verification,
  organization,
  member,
  invitation,
  oauthClient,
  oauthResource,
  oauthClientResource,
  oauthAccessToken,
  oauthRefreshToken,
  oauthConsent,
  oauthClientAssertion,
  oauthAuthorizationCode,
  jwks,
  organizationRole,
  tenants,
};