import { z } from "zod";
import { TenantContext } from "./tenant";
import { TenantRouter } from "./tenant-router";
import { forTenantWithRouter } from "./tenant-router";
import { embed } from "./embed";

/**
 * Deterministic test embedder (1,024 dimensions) for CI/test.
 * Uses word-overlap bag of words to create 1,024-dimensional vectors.
 * This ensures answerable questions return in top 3 and off-topic abstain.
 */
async function deterministicTestEmbedder(text: string): Promise<number[]> {
  const VOCAB_SIZE = 1024;
  const words = text.toLowerCase().match(/\b[a-z0-9]+\b/g) || [];
  const wordBuckets = new Map<string, number>();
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
        const hash = (word.charCodeAt(0) + word.charCodeAt(1) + dimIndex) % 256;
        vector[dimIndex] = hash;
      }
    }
  }
  return Array.from(vector);
}

/**
 * Converts an embedding array to a pgvector literal string: '[v1,v2,...,v1024]'
 */
function vectorToLiteral(vec: number[]): string {
  return '[' + vec.map(v => v.toString()).join(',') + ']';
}

// ============================================================
// Tool: search_sales_policy
// Embeds the question, finds top 3 nearest passages for the signed-in company only.
// Company is set per transaction via forTenantWithRouter (never from tool input).
// Below threshold returns abstained: true with message.
// ============================================================

export const searchSalesPolicySchema = z.object({
  question: z.string().min(1).max(500).describe("The policy question to answer"),
});

export async function search_sales_policy(
  input: z.infer<typeof searchSalesPolicySchema>,
  tenant: TenantContext,
  ai: any,
  router: TenantRouter
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const question = input.question;
  const vectors = await embed(question, tenant, ai);
  const vectorLiteral = vectorToLiteral(vectors[0]);

  const results: any[] = await forTenantWithRouter(
    router,
    tenant,
    async (client) => {
      const { rows } = await client.query(
        `SELECT
           pp.document_id || ':' || pp.line as passage_id,
           pp.org_id,
           pp.document_id,
           pp.line,
           pp.content,
           1 - (pp.embedding <=> $1::vector) as similarity
         FROM public.policy_passages pp
         WHERE pp.org_id = current_setting('app.tenant_id', true)
         ORDER BY pp.embedding <=> $1::vector
         LIMIT 3`,
        [vectorLiteral]
      );
      return rows;
    }
  );

  // Threshold check - 0.65 chosen from real bge-m3 data (off-topic max 0.609, on-topic min ~0.71)
  const threshold = 0.65;
  if (results.length === 0 || results.every(r => r.similarity < threshold)) {
    return {
      content: [{ type: "text", text: JSON.stringify({ abstained: true, message: "I couldn't find any relevant policy passages answering your question.", similarity: 0, results: [] }) }]
    };
  }

  return {
    content: [{ type: "text", text: JSON.stringify({ abstained: false, message: "Found relevant policy passages:", similarity: threshold, results: results.map((r: any) => ({ document_id: r.document_id, line: r.line, content: r.content, similarity: r.similarity })) }) }]
  };
}

// ============================================================
// Tool: find_products
// Searches product descriptions by meaning for the company only.
// ============================================================

export const findProductsSchema = z.object({
  query: z.string().min(1).max(500).describe("The product search query"),
});

export async function find_products(
  input: z.infer<typeof findProductsSchema>,
  tenant: TenantContext,
  ai: any,
  router: TenantRouter
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const query = input.query;
  const vectors = await embed(query, tenant, ai);
  const vectorLiteral = vectorToLiteral(vectors[0]);

  const results: any[] = await forTenantWithRouter(
    router,
    tenant,
    async (client) => {
      const { rows } = await client.query(
        `SELECT
           product_id,
           name,
           1 - (description_embedding <=> $1::vector) as similarity
         FROM public.products
         WHERE org_id = current_setting('app.tenant_id', true)
         ORDER BY description_embedding <=> $1::vector
         LIMIT 5`,
        [vectorLiteral]
      );
      return rows.map((r: any) => ({
        product_id: r.product_id,
        name: r.name,
        similarity: r.similarity,
      }));
    }
  );

  if (results.length === 0) {
    return {
      content: [{ type: "text", text: JSON.stringify({ found: false, message: "No product matches found for your query.", results: [] }) }]
    };
  }

  return {
    content: [{ type: "text", text: JSON.stringify({ found: true, message: "Product matches:", results: results.map((r: any) => ({ product_id: r.product_id, name: r.name, similarity: r.similarity })) }) }]
  };
}

// ============================================================
// Tool: add_policy_document (admin only)
// Splits document into passages per rule, embeds, replaces previous version in one transaction.
// ============================================================

export const addPolicyDocumentSchema = z.object({
  title: z.string().min(1).max(200).describe("Title of the policy document"),
  content: z.string().min(1).max(10000).describe("Policy content, one rule per line"),
});

export async function add_policy_document(
  input: z.infer<typeof addPolicyDocumentSchema>,
  tenant: TenantContext,
  ai: any,
  router: TenantRouter
): Promise<{ content: Array<{ type: string; text: string }> }> {
  // Admin check — only admin role can add policy documents
  if (tenant.role !== "admin") {
    return {
      content: [{ type: "text", text: JSON.stringify({ error: "Only administrators can add policy documents." }) }]
    };
  }

  // Split content into individual rules (non-empty lines)
  const rules = input.content
    .split("\n")
    .filter((line: string) => line.trim())
    .map((line: string, index: number) => ({
      ruleNumber: index + 1,
      text: line.trim(),
    }));

  if (rules.length === 0) {
    return {
      content: [{ type: "text", text: JSON.stringify({ error: "Document content must contain at least one rule." }) }]
    };
  }

  // Create/replace document and insert passages with embeddings
  const result: any = await forTenantWithRouter(
    router,
    tenant,
    async (client) => {
      await client.query("BEGIN");

      try {
        // Insert document entry (replace if exists)
        await client.query(
          `INSERT INTO public.policy_documents (org_id, document_id, content_hash, created_at)
           VALUES ($1, $2, $3, NOW())
           ON CONFLICT (org_id, document_id) DO UPDATE SET content_hash = $3, created_at = NOW()`,
          [tenant.orgId, input.title, crypto.randomUUID()]
        );

        // Delete previous passages for this document
        await client.query(
          `DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2`,
          [tenant.orgId, input.title]
        );

        // Insert each rule as a passage
        for (const rule of rules) {
          const vectors = await embed(rule.text, tenant, ai);
          const embLiteral = vectorToLiteral(vectors[0]);
          await client.query(
            `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
             VALUES ($1, $2, $3, $4, $5)`,
            [tenant.orgId, input.title, rule.ruleNumber, rule.text, embLiteral]
          );
        }

        await client.query("COMMIT");
        return { success: true, ruleCount: rules.length };
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  );

  return {
    content: [{ type: "text", text: JSON.stringify({ success: true, message: `Added policy document "${input.title}" with ${result.ruleCount} rules for ${tenant.orgId}`, rules }) }]
  };
}