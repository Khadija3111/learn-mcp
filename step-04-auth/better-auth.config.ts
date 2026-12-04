// Better Auth configuration - placeholder for actual implementation
// The actual Better Auth instance is created in src/index.ts with the D1 binding from env

export const betterAuthConfig = {
  // Configuration will be applied when creating the auth instance in handleRequest
  database: null, // Will be set to drizzleAdapter(env.DB)
  secret: "placeholder",
  plugins: [],
  disabledPaths: ["/token"],
};