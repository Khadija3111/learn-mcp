import { TenantContext, Tier } from "./tenant";
import { Client } from "pg";
import { randomUUID } from "crypto";

/**
 * Deterministic test embedder for CI - no network required
 * Uses word-overlap bag of words to create 1,024-dimensional vectors
 * Each word gets a fixed bucket, then hashed to 1,024 dimensions
 * This ensures answerable questions return in top 3 and off-topic abstain
 */
async function deterministicTestEmbedder(text: string, tenant: TenantContext): Promise<number[]> {
  // Fixed vocabulary size for deterministic hashing
  const VOCAB_SIZE = 1024;

  // Simple word tokenizer
  const words = text.toLowerCase().match(/\b[a-z0-9]+\b/g) || [];

  // Create a map of word -> fixed bucket index (0-127)
  const wordBuckets = new Map<string, number>();
  for (const word of words) {
    if (!wordBuckets.has(word)) {
      // Assign word to a bucket using simple hash
      const hash = (word.charCodeAt(0) + word.charCodeAt(1) + word.charCodeAt(2)) % 128;
      wordBuckets.set(word, hash);
    }
  }

  // Create 1,024-dimensional vector (128 buckets × 8 dimensions per bucket)
  const vector = new Array<number>(VOCAB_SIZE).fill(0);

  // For each word, set 8 dimensions in its bucket
  for (const [word, bucket] of wordBuckets) {
    for (let i = 0; i < 8; i++) {
      const dimIndex = bucket * 8 + i;
      if (dimIndex < VOCAB_SIZE) {
        // Simple deterministic hash of word + dimension
        const hash = (word.charCodeAt(0) + word.charCodeAt(1) + dimIndex) % 256;
        vector[dimIndex] = hash;
      }
    }
  }

  return vector;
}

/**
 * Calls Cloudflare Workers AI bge-m3 via env.AI binding.
 * This is the production path in the Worker runtime.
 */
async function realBgeM3EmbedderWithAI(text: string, ai: any): Promise<number[]> {
  const result = await ai.run('@cf/baai/bge-m3', { text });
  // Response format: { data: [number[]] }
  if (result && result.data && Array.isArray(result.data[0]) && result.data[0].length === 1024) {
    return result.data[0];
  }
  throw new Error(`Unexpected bge-m3 AI binding response format: ${JSON.stringify(result)}`);
}

/**
 * Calls Cloudflare Workers AI bge-m3 REST API to generate embeddings (Node fallback).
 * Input format: { text: string }
 * Output: { data: [{ embedding: number[] }] }
 */
async function realBgeM3EmbedderREST(text: string): Promise<number[]> {
  const accountId = process.env.AI_ACCOUNT_ID;
  const apiToken = process.env.AI_API_TOKEN;

  if (!accountId || !apiToken) {
    throw new Error(
      "AI_ACCOUNT_ID and AI_API_TOKEN must be set for real bge-m3 embeddings. " +
      "Set them in .dev.vars or leave TEST_EMBEDDING_MODE=deterministic for CI."
    );
  }

  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/baai/bge-m3`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text }),
    },
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`bge-m3 REST API error ${res.status}: ${err}`);
  }

  const data: any = await res.json();
  // Response format: { result: { data: [number[]], ... } } - embedding is directly in data[0]
  if (data.result && data.result.data && Array.isArray(data.result.data[0]) && data.result.data[0].length === 1024) {
    return data.result.data[0];
  }

  throw new Error(`Unexpected bge-m3 API response format: ${JSON.stringify(data)}`);
}

/**
 * Main embed function used by search_sales_policy, find_products, and admin add_policy_document
 *
 * In the Worker runtime: uses env.AI binding (preferred, no REST call needed)
 * In Node tests/CI with TEST_EMBEDDING_MODE=deterministic: uses deterministic test embedder
 * In Node real execution (scripts): calls Cloudflare REST API directly
 *
 * @param text Text to embed (policy question, policy document, product description)
 * @param tenant Tenant context for company-specific processing
 * @param ai Optional Cloudflare AI binding (only available in Worker runtime)
 * @returns Array with one number[] vector (always exactly 1,024 dimensions)
 */
export async function embed(
  text: string,
  tenant: TenantContext,
  ai?: any
): Promise<number[][]> {
  // Use test embedder when TEST_EMBEDDING_MODE=deterministic (CI only)
  if (process.env.TEST_EMBEDDING_MODE === "deterministic") {
    const vector = await deterministicTestEmbedder(text, tenant);
    if (vector.length !== 1024) {
      throw new Error(`Embed vector has ${vector.length} dimensions, expected 1024`);
    }
    return [vector];
  }

  // In production Worker runtime: use env.AI binding
  if (ai) {
    const vector = await realBgeM3EmbedderWithAI(text, ai);
    if (vector.length !== 1024) {
      throw new Error(`Embed vector has ${vector.length} dimensions, expected 1024`);
    }
    return [vector];
  }

  // In Node real execution (e.g. loadPolicyDataForCompany script): call REST API
  const vector = await realBgeM3EmbedderREST(text);
  if (vector.length !== 1024) {
    throw new Error(`Embed vector has ${vector.length} dimensions, expected 1024`);
  }
  return [vector];
}

/**
 * Load policy documents for a company into policy_passages table.
 * Inserts directly into the correct Neon database for that company.
 *
 * @param tenant Tenant context for the company (orgId + tier determines which DB)
 * @returns Promise<void>
 */
export async function loadPolicyDataForCompany(tenant: TenantContext): Promise<void> {
  // Select the correct database URL for this company's tier
  const connectionString =
    tenant.tier === "enterprise"
      ? process.env.TEST_DATABASE_URL_ENTERPRISE_CONNECTOR
      : process.env.TEST_DATABASE_URL_CONNECTOR;

  if (!connectionString) {
    throw new Error(`No connection string configured for tier ${tenant.tier}`);
  }

  // Simulate policy documents for each company
  let samplePolicies: string[];
  if (tenant.orgId.startsWith("org_a") || tenant.orgId === "org_c_shared_002") {
    samplePolicies = [
      "Company A offers 10% discount on orders over $100",
      "Company A returns all items within 30 days for full refund",
      "Company A credit terms: net 30",
      "Company A minimum order: $50",
      "Company A shipping: free on orders over $75",
    ];
  } else if (tenant.orgId.startsWith("org_b")) {
    samplePolicies = [
      "Company B offers 15% discount on orders over $150",
      "Company B returns all items within 45 days for full refund",
      "Company B credit terms: net 60",
      "Company B minimum order: $100",
      "Company B shipping: free on orders over $100",
    ];
  } else {
    throw new Error(`Unknown company: ${tenant.orgId}`);
  }

  const client = new Client({ connectionString });
  await client.connect();

  try {
    for (let i = 0; i < samplePolicies.length; i++) {
      const content = samplePolicies[i];
      const documentId = `policy-${tenant.orgId}-${i + 1}`;

      // Embed the passage (always 1,024 dimensions)
      const vectors = await embed(content, tenant);
      const embedding = vectors[0];

      await client.query("BEGIN");
      try {
        // Insert document entry
        await client.query(
          "INSERT INTO public.policy_documents (org_id, document_id, content_hash, created_at) VALUES ($1, $2, $3, NOW())",
          [tenant.orgId, documentId, randomUUID()]
        );

        // Insert passage with embedding
        await client.query(
          "INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5)",
          [tenant.orgId, documentId, i + 1, content, embedding]
        );

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    await client.end();
  }
}