#!/usr/bin/env node
// Script to load policy data for both companies into their respective databases
// Uses direct connection to each company's database with proper tenant_id setting

import { Pool } from 'pg';

// Deterministic embedder (1,024 dimensions)
function deterministicTestEmbedder(text) {
  const VOCAB_SIZE = 1024;
  const words = text.toLowerCase().match(/\b[a-z0-9]+\b/g) || [];
  const wordBuckets = new Map();
  for (const word of words) {
    if (!wordBuckets.has(word)) {
      const hash = (word.charCodeAt(0) + word.charCodeAt(1) + word.charCodeAt(2)) % 128;
      wordBuckets.set(word, hash);
    }
  }
  const vector = new Uint8Array(VOCAB_SIZE);
  for (const [word, bucket] of wordBuckets) {
    for (let i = 0; i < 8; i++) {
      const dimIndex = bucket * 8 + i;
      if (dimIndex < VOCAB_SIZE) {
        const h = (word.charCodeAt(0) + word.charCodeAt(1) + dimIndex) % 256;
        vector[dimIndex] = h;
      }
    }
  }
  return vector;
}

// Company A (shared tier) - uses shared DB
const COMPANY_A = {
  orgId: process.env.COMPANY_A_ORG_ID || "org_a_shared_001",
  dbUrl: process.env.TEST_DATABASE_URL_CONNECTOR,
  policies: [
    "Company A offers 10% discount on orders over $100",
    "Company A returns all items within 30 days for full refund",
    "Company A credit terms: net 30",
    "Company A minimum order: $50",
    "Company A shipping: free on orders over $75",
  ],
};

// Company B (enterprise tier) - uses enterprise DB
const COMPANY_B = {
  orgId: process.env.COMPANY_B_ORG_ID || "org_b_enterprise_001",
  dbUrl: process.env.TEST_DATABASE_URL_ENTERPRISE_CONNECTOR,
  policies: [
    "Company B offers 15% discount on orders over $150",
    "Company B returns all items within 45 days for full refund",
    "Company B credit terms: net 60",
    "Company B minimum order: $100",
    "Company B shipping: free on orders over $100",
  ],
};

async function loadCompany(company) {
  const client = new Pool({ connectionString: company.dbUrl });
  await client.connect();

  // Set tenant_id for this transaction (required for RLS)
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [company.orgId]);

  try {
    for (let i = 0; i < company.policies.length; i++) {
      const content = company.policies[i];
      const documentId = `policy-${company.orgId}-${i + 1}`;
      const embedding = deterministicTestEmbedder(content);

      if (embedding.length !== 1024) {
        throw new Error(`Embedding has ${embedding.length} dimensions, expected 1024`);
      }

      await client.query(
        "INSERT INTO public.policy_documents (org_id, document_id, content_hash, created_at) VALUES ($1, $2, $4, NOW())",
        [company.orgId, documentId, crypto.randomUUID()]
      );

      await client.query(
        "INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5)",
        [company.orgId, documentId, i + 1, content, embedding]
      );
    }
    await client.query("COMMIT");
    console.log(`✅ ${company.orgId}: ${company.policies.length} passages loaded`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

async function main() {
  await loadCompany(COMPANY_A);
  await loadCompany(COMPANY_B);
  console.log("\n🎉 All policy data loaded for both companies");
}

main().catch((err) => {
  console.error("\n💥 Embed script failed:", err.message);
  process.exit(1);
});