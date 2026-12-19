/**
 * Retrieval eval script for Step 8 semantic search pgvector.
 * Reads questions from evals/retrieval.json and runs against real Neon databases.
 * Reports recall@3 and correct abstention rate for all retrieval questions.
 *
 * Run with: node --env-file=.dev.vars scripts/eval-retrieval.mjs
 */

import { Pool } from "pg";
import fetch from "node-fetch";
import fs from "fs";
import path from "path";

const sharedPool = new Pool({ connectionString: process.env.TEST_DATABASE_URL_CONNECTOR });
const enterprisePool = new Pool({ connectionString: process.env.TEST_DATABASE_URL_ENTERPRISE_CONNECTOR });

const ACCOUNT_ID = process.env.AI_ACCOUNT_ID;
const API_TOKEN = process.env.AI_API_TOKEN;

async function realBgeM3Embedder(text) {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/@cf/baai/bge-m3`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${API_TOKEN}`,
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
    return data.result.data[0];
  }

  throw new Error(`Unexpected bge-m3 API response format: ${JSON.stringify(data)}`);
}

function vectorToLiteral(vec) {
  return '[' + vec.map(v => v.toString()).join(',') + ']';
}

const COMPANY_A = { orgId: "org_a_shared_001", pool: sharedPool };
const COMPANY_B = { orgId: "org_b_enterprise_001", pool: enterprisePool };

// Load questions from evals/retrieval.json
const evalsPath = path.resolve("evals/retrieval.json");
const evalsData = JSON.parse(fs.readFileSync(evalsPath, "utf-8"));
const evalQuestions = evalsData.retrieval_eval.questions.map(q => ({
  id: q.id,
  company: q.company === "org_a_shared_001" ? COMPANY_A : COMPANY_B,
  question: q.question,
  expect: q.expected.abstain ? null : q.expected.doc_id_contains,
  abstainExpected: q.expected.abstain,
}));

const THRESHOLD = 0.65; // Chosen from real bge-m3 data: answerable min ~0.71, off-topic max 0.609

async function runQuery(company, sql, params) {
  const client = await company.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [company.orgId]);
    const res = await client.query(sql, params);
    await client.query("COMMIT");
    return res.rows;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  console.log(`Running ${evalQuestions.length} retrieval questions with REAL bge-m3 embeddings (threshold=${THRESHOLD})...\n`);

  const results = [];

  for (const q of evalQuestions) {
    const vector = await realBgeM3Embedder(q.question);
    const vectorLiteral = vectorToLiteral(vector);

    const rows = await runQuery(q.company, `
      SELECT pp.document_id,
       1 - (pp.embedding <=> $1::vector) as similarity
      FROM public.policy_passages pp
      WHERE pp.org_id = current_setting('app.tenant_id', true)
      ORDER BY pp.embedding <=> $1::vector
      LIMIT 3
    `, [vectorLiteral]);

    const topDocIds = rows.map(r => r.document_id);
    const topSim = rows.map(r => r.similarity);
    const maxSim = rows.length > 0 ? Math.max(...topSim) : 0;
    const foundInTop3 = q.expect ? topDocIds.includes(q.expect) : false;
    const abstainCorrect = q.abstainExpected ? (maxSim < THRESHOLD) : true;

    console.log(`${q.id} [${q.company.orgId}] "${q.question}"`);
    console.log(`  Expected: ${q.expect || "abstain"} | MaxSim: ${maxSim.toFixed(4)} | Top-3: [${topSim.map(s => s.toFixed(4)).join(", ")}]`);
    console.log(`  Top-3 docs: [${topDocIds.join(", ")}]`);
    if (q.abstainExpected) {
      console.log(`  Abstain: ${abstainCorrect ? "CORRECT" : "WRONG"} (threshold=${THRESHOLD})`);
    } else {
      console.log(`  FoundInTop3: ${foundInTop3 ? "YES" : "NO"}`);
    }
    console.log();

    results.push({
      id: q.id,
      company: q.company.orgId,
      question: q.question,
      expectedDoc: q.expect,
      topSims: topSim,
      topDocs: topDocIds,
      foundInTop3,
      abstainCorrect,
      maxSim
    });
  }

  // Summary
  const answerable = results.filter(r => r.expectedDoc !== null);
  const offTopic = results.filter(r => r.expectedDoc === null);

  const recallNumerator = answerable.filter(r => r.foundInTop3).length;
  const recallDenominator = answerable.length;
  const abstainNumerator = offTopic.filter(r => r.abstainCorrect).length;
  const abstainDenominator = offTopic.length;

  console.log("=".repeat(80));
  console.log(`FINAL EVAL RESULTS (real bge-m3 embeddings, threshold=${THRESHOLD})`);
  console.log("=".repeat(80));
  console.log(`Answerable Recall@3: ${recallNumerator}/${recallDenominator} (${(recallNumerator/recallDenominator*100).toFixed(1)}%)`);
  console.log(`Off-topic Correct Abstention: ${abstainNumerator}/${abstainDenominator} (${(abstainNumerator/abstainDenominator*100).toFixed(1)}%)`);
  console.log("");

  console.log("DETAILED SCORES:");
  for (const r of answerable) {
    console.log(`  ${r.id} [${r.company}] "${r.question}": MaxSim=${r.maxSim.toFixed(4)} | Top-3=[${r.topSims.map(s => s.toFixed(4)).join(", ")}] | Found=${r.foundInTop3 ? "YES" : "NO"}`);
  }
  for (const r of offTopic) {
    console.log(`  ${r.id} [${r.company}] "${r.question}": MaxSim=${r.maxSim.toFixed(4)} | Top-3=[${r.topSims.map(s => s.toFixed(4)).join(", ")}] | Abstain=${r.abstainCorrect ? "CORRECT" : "WRONG"}`);
  }

  // Show threshold gap
  const offTopicMaxSims = offTopic.map(r => r.maxSim);
  const answerableMinSims = answerable.map(r => r.maxSim);
  console.log("\nTHRESHOLD ANALYSIS:");
  console.log(`  Off-topic max similarities: [${offTopicMaxSims.map(s => s.toFixed(4)).join(", ")}]`);
  console.log(`  Answerable min similarities: [${answerableMinSims.map(s => s.toFixed(4)).join(", ")}]`);
  console.log(`  Gap: ${(Math.min(...answerableMinSims) - Math.max(...offTopicMaxSims)).toFixed(4)}`);

  await sharedPool.end();
  await enterprisePool.end();
}

main().catch(e => { console.error('Error:', e.message); process.exit(1); });