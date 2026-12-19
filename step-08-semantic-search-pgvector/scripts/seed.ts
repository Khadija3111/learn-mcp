#!/usr/bin/env node
/**
 * Seed script for Step 08 Semantic Search with pgvector.
 * Reads all companies from D1 auth database, then seeds products + policy
 * into each company's tier-appropriate Neon database.
 * Idempotent: safe to re-run.
 */

import { Pool, Client } from "pg";
import { randomUUID } from "crypto";

const {
  TEST_DATABASE_URL_CONNECTOR,
  TEST_DATABASE_URL_ENTERPRISE_CONNECTOR,
  AI_ACCOUNT_ID,
  AI_API_TOKEN,
  D1_DATABASE_ID,
  BETTER_AUTH_SECRET
} = process.env;

if (!AI_ACCOUNT_ID || !AI_API_TOKEN) {
  console.error("❌ AI_ACCOUNT_ID and AI_API_TOKEN must be set for real bge-m3 embeddings.");
  process.exit(1);
}

// D1 connection via Cloudflare API (remote D1)
const AI_ACCOUNT_ID_D1 = process.env.AI_ACCOUNT_ID; // reuse same account ID

async function getCompaniesFromD1(): Promise<Array<{ orgId: string; name: string; tier: string }>> {
  // Use wrangler D1 API via execSync (works with existing auth)
  const { execSync } = await import('node:child_process');
  const output = execSync('npx wrangler d1 execute learn-mcp-step-08 --remote --command "SELECT o.id as org_id, o.name, t.tier FROM organization o JOIN tenants t ON t.org_id = o.id WHERE t.tier IN (\'shared\', \'enterprise\')"', {
    encoding: 'utf-8',
    timeout: 30000,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  // Parse output - wrangler returns array with one element containing {results: [...]}
  const jsonMatch = output.match(/\[\s*\{[\s\S]*\}\s*\]/);
  if (!jsonMatch) {
    throw new Error(`Could not parse wrangler output: ${output}`);
  }

  const wrapper = JSON.parse(jsonMatch[0]);
  if (!wrapper[0] || !wrapper[0].results) {
    throw new Error(`Unexpected wrangler response structure`);
  }

  return wrapper[0].results.map((row: any) => ({
    orgId: row.org_id,
    name: row.name,
    tier: row.tier
  }));
}

// Call Cloudflare Workers AI bge-m3 REST API
async function realBgeM3Embedder(text: string): Promise<number[]> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${AI_ACCOUNT_ID}/ai/run/@cf/baai/bge-m3`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${AI_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text }),
    }
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`bge-m3 REST API error ${res.status}: ${err}`);
  }

  const data = await res.json();
  if (data.result && data.result.data && Array.isArray(data.result.data[0]) && data.result.data[0].length === 1024) {
    return data.result.data[0] as number[];
  }

  throw new Error(`Unexpected bge-m3 API response format: ${JSON.stringify(data)}`);
}

interface ProductInfo {
  name: string;
  category: string;
  price: number;
}

const SHARED_PRODUCTS: ProductInfo[] = [
  { name: "Laptop Pro", category: "Electronics", price: 1299.00 },
  { name: "Wireless Mouse", category: "Electronics", price: 29.99 },
  { name: "Notebook Pack", category: "Office Supplies", price: 12.99 },
  { name: "Vaccine Cooler", category: "Cold Storage", price: 499.99 },
  { name: "Insulated Shipping Box", category: "Cold Storage", price: 89.99 },
  { name: "Desk Organizer", category: "Office Supplies", price: 24.99 },
  { name: "Gel Pen Pack", category: "Office Supplies", price: 8.99 },
  { name: "Sticky Notes", category: "Office Supplies", price: 5.99 },
  { name: "Monitor Stand", category: "Office Supplies", price: 39.99 },
  { name: "USB-C Hub", category: "Electronics", price: 49.99 }
];

const ENTERPRISE_PRODUCTS: ProductInfo[] = [
  { name: "Server Rack", category: "Enterprise", price: 2499.00 },
  { name: "Enterprise SSD", category: "Enterprise", price: 1199.99 },
  { name: "Network Switch", category: "Enterprise", price: 499.99 },
  { name: "Cold Storage Unit", category: "Cold Storage", price: 1499.99 },
  { name: "Insulated Cargo Container", category: "Cold Storage", price: 799.99 },
  { name: "Filing Cabinet", category: "Office Supplies", price: 349.99 },
  { name: "Document Scanner", category: "Office Supplies", price: 699.99 },
  { name: "Office Chair", category: "Office Supplies", price: 499.99 },
  { name: "Whiteboard", category: "Office Supplies", price: 299.99 },
  { name: "Laptop Lock", category: "Office Supplies", price: 49.99 }
];

const SHARED_POLICIES = [
  "Company A offers 10% discount on orders over $100",
  "Company A returns all items within 30 days for full refund",
  "Company A credit terms: net 30",
  "Company A minimum order: $50",
  "Company A shipping: free on orders over $75"
];

const ENTERPRISE_POLICIES = [
  "Company B offers 15% discount on orders over $150",
  "Company B returns all items within 45 days for full refund",
  "Company B credit terms: net 60",
  "Company B minimum order: $100",
  "Company B shipping: free on orders over $100"
];

async function seedCompany(dbUrl: string, orgId: string, name: string, tier: string) {
  const pool = new Pool({ connectionString: dbUrl });
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

    console.log(`\n🌱 Seeding ${name} (${orgId}) [${tier}]...`);

    // ---- 1. Categories ----
    const baseCategories = ["Electronics", "Office Supplies", "Cold Storage"];
    const allCategories = tier === "enterprise"
      ? [...baseCategories, "Enterprise"]
      : baseCategories;

    await client.query(`
      INSERT INTO public.categories (org_id, name)
      VALUES ${allCategories.map((_, i) => `($1, $${i + 2})`).join(', ')}
      ON CONFLICT (org_id, name) DO NOTHING
    `, [orgId, ...allCategories]);

    const catRows = await client.query(`SELECT category_id, name FROM public.categories WHERE org_id = $1`, [orgId]);
    const catMap = new Map<string, number>();
    for (const row of catRows.rows) catMap.set(row.name, row.category_id);

    // ---- 2. Products with embeddings ----
    const products = tier === "enterprise" ? ENTERPRISE_PRODUCTS : SHARED_PRODUCTS;
    let productsSeeded = 0;

    for (const product of products) {
      const prodResult = await client.query(`
        INSERT INTO public.products (org_id, name, category_id, list_price)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (org_id, name) DO NOTHING
        RETURNING product_id, name, description_embedding
      `, [orgId, product.name, catMap.get(product.category), product.price]);

      if (prodResult.rows.length > 0) {
        const alreadyEmbedded = prodResult.rows[0].description_embedding &&
          Array.isArray(prodResult.rows[0].description_embedding) &&
          prodResult.rows[0].description_embedding.length === 1024;

        if (alreadyEmbedded) {
          productsSeeded++;
          continue;
        }

        console.log(`  🔢 Embedding ${product.name} via bge-m3...`);
        const embedding = await realBgeM3Embedder(product.name);
        const embeddingLiteral = '[' + embedding.join(',') + ']';

        await client.query(`
          UPDATE public.products
          SET description_embedding = $1
          WHERE org_id = $2 AND name = $3
        `, [embeddingLiteral, orgId, product.name]);
        productsSeeded++;
      }
    }

    // ---- 3. Sales Policy ----
    const policies = tier === "enterprise" ? ENTERPRISE_POLICIES : SHARED_POLICIES;

    // Insert document
    const documentId = `sales-policy-${orgId}`;
    await client.query(`
      INSERT INTO public.policy_documents (org_id, document_id, content_hash, created_at)
      VALUES ($1, $2, $3, NOW())
      ON CONFLICT (org_id, document_id) DO UPDATE SET content_hash = $3, created_at = NOW()
    `, [orgId, documentId, randomUUID()]);

    // Delete old passages
    await client.query(`
      DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2
    `, [orgId, documentId]);

    // Insert new passages with embeddings
    for (let i = 0; i < policies.length; i++) {
      const embedding = await realBgeM3Embedder(policies[i]);
      const embeddingLiteral = '[' + embedding.join(',') + ']';
      await client.query(`
        INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
        VALUES ($1, $2, $3, $4, $5)
      `, [orgId, documentId, i + 1, policies[i], embeddingLiteral]);
    }

    await client.query("COMMIT");
    console.log(`  ✅ ${name}: ${productsSeeded} products, ${policies.length} policy passages seeded`);

  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.release();
    await pool.end();
  }
}

async function main() {
  console.log("🚀 Starting Step 08 dynamic seed from D1...\n");

  if (!TEST_DATABASE_URL_CONNECTOR || !TEST_DATABASE_URL_ENTERPRISE_CONNECTOR) {
    console.error("❌ TEST_DATABASE_URL_CONNECTOR and TEST_DATABASE_URL_ENTERPRISE_CONNECTOR must be set");
    process.exit(1);
  }

  if (!D1_DATABASE_ID || !BETTER_AUTH_SECRET) {
    console.error("❌ D1_DATABASE_ID and BETTER_AUTH_SECRET must be set for D1 access");
    process.exit(1);
  }

  // Get all companies from D1
  const companies = await getCompaniesFromD1();
  console.log(`Found ${companies.length} companies in D1:`);
  for (const c of companies) {
    console.log(`  - ${c.name} (${c.orgId}) [${c.tier}]`);
  }

  // Seed each company
  for (const company of companies) {
    const dbUrl = company.tier === "enterprise"
      ? TEST_DATABASE_URL_ENTERPRISE_CONNECTOR!
      : TEST_DATABASE_URL_CONNECTOR!;

    await seedCompany(dbUrl, company.orgId, company.name, company.tier);
  }

  console.log("\n🎉 Dynamic seeding completed!");
}

main().catch(err => {
  console.error("\n💥 Seed failed:", err);
  process.exit(1);
});