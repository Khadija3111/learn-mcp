#!/usr/bin/env node
/**
 * Seed script for Step 07 multi-tenancy.
 * Creates companies with distinct data across both Neon databases.
 * Usage: node --env-file=.dev.vars scripts/seed.ts
 */

import { Client } from "pg";
import { randomUUID } from "crypto";

const { DATABASE_URL, STEP_7_DATABASE_URL_ENTERPRISE } = process.env;

// Real company IDs from D1 - passed as environment variables
interface CompanyConfig {
  orgId: string;
  name: string;
  tier: "shared" | "enterprise";
  adminEmail: string;
  adminName: string;
  memberEmail?: string;
  memberName?: string;
  // Dynamic data per company
  productNames: string[];
  customerNames: string[];
  customerEmails: string[];
  orderIds: string[];
}

const COMPANY_A: CompanyConfig = {
  orgId: process.env.COMPANY_A_ORG_ID || "org_a_shared_001",
  name: "Company A (Shared)",
  tier: "shared",
  adminEmail: "admin_a@example.com",
  adminName: "Admin A",
  memberEmail: "member_a@example.com",
  memberName: "Member A",
  productNames: ['Laptop Pro', 'Wireless Mouse', 'Notebook Pack'],
  customerNames: ['Acme Corp', 'Globex Inc'],
  customerEmails: ['acme@example.com', 'globex@example.com'],
  orderIds: ['ORD-A-00001', 'ORD-A-00002', 'ORD-A-00003'],
};

const COMPANY_C: CompanyConfig = {
  orgId: process.env.COMPANY_C_ORG_ID || "org_c_shared_002",
  name: "Company C (Shared)",
  tier: "shared",
  adminEmail: "admin_c@example.com",
  adminName: "Admin C",
  memberEmail: "member_c@example.com",
  memberName: "Member C",
  productNames: ['Desktop Pro', 'Mechanical Keyboard', 'Monitor Stand'],
  customerNames: ['Wayne Enterprises', 'Stark Industries'],
  customerEmails: ['wayne@example.com', 'stark@example.com'],
  orderIds: ['ORD-C-00001', 'ORD-C-00002', 'ORD-C-00003'],
};

const COMPANY_B: CompanyConfig = {
  orgId: process.env.COMPANY_B_ORG_ID || "org_b_enterprise_001",
  name: "Company B (Enterprise)",
  tier: "enterprise",
  adminEmail: "admin_b@example.com",
  adminName: "Admin B",
  productNames: ['Server Rack', 'Enterprise SSD', 'Network Switch'],
  customerNames: ['Umbrella Corp', 'Cyberdyne Systems'],
  customerEmails: ['umbrella@example.com', 'cyberdyne@example.com'],
  orderIds: ['ORD-B-00001', 'ORD-B-00002', 'ORD-B-00003'],
};

async function seedNeon(connectionString: string, label: string, companies: CompanyConfig[]) {
  console.log(`\n🌱 Seeding ${label}...`);
  const client = new Client({ connectionString });

  try {
    await client.connect();

    for (const company of companies) {
      const orgId = company.orgId;

      // Categories - let DB auto-generate category_id (BIGINT IDENTITY)
      const catResult = await client.query(`
        INSERT INTO public.categories (org_id, name)
        VALUES ($1, 'Electronics'), ($1, 'Office Supplies')
        ON CONFLICT (org_id, name) DO NOTHING
        RETURNING category_id, name
      `, [orgId]);
      console.log(`  Categories: ${catResult.rows.map(r => r.name).join(', ')}`);

      // Get category_ids for products
      const catMap = new Map();
      const cats = await client.query(`SELECT category_id, name FROM public.categories WHERE org_id = $1`, [orgId]);
      for (const row of cats.rows) catMap.set(row.name, row.category_id);

      // Products - use dynamic product names per company
      const productNames = company.productNames;

      const prodResult = await client.query(`
        INSERT INTO public.products (org_id, name, category_id, list_price)
        VALUES
          ($1, $2, $3, 1299.00),
          ($1, $4, $5, 49.99),
          ($1, $6, $7, 19.99)
        ON CONFLICT (org_id, name) DO NOTHING
        RETURNING product_id, name
      `, [orgId, productNames[0], catMap.get('Electronics'), productNames[1], catMap.get('Electronics'), productNames[2], catMap.get('Office Supplies')]);
      console.log(`  Products: ${prodResult.rows.map(r => r.name).join(', ')}`);

      // Get product_ids for order_items
      const prodMap = new Map();
      const prods = await client.query(`SELECT product_id, name FROM public.products WHERE org_id = $1`, [orgId]);
      for (const row of prods.rows) prodMap.set(row.name, row.product_id);

      // Customers - use dynamic customer names per company
      const customerNames = company.customerNames;
      const customerEmails = company.customerEmails;

      const custResult = await client.query(`
        INSERT INTO public.customers (org_id, name, email, city)
        VALUES
          ($1, $2, $3, 'San Francisco'),
          ($1, $4, $5, 'New York')
        ON CONFLICT (org_id, email) DO NOTHING
        RETURNING customer_id, name
      `, [orgId, customerNames[0], customerEmails[0], customerNames[1], customerEmails[1]]);
      console.log(`  Customers: ${custResult.rows.map(r => r.name).join(', ')}`);

      // Get customer_ids for orders
      const custMap = new Map();
      const custs = await client.query(`SELECT customer_id, name FROM public.customers WHERE org_id = $1`, [orgId]);
      for (const row of custs.rows) custMap.set(row.name, row.customer_id);

      // Orders - use dynamic order IDs per company
      const orderIds = company.orderIds;

      await client.query(`
        INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
        VALUES
          ($1, $2, '2024-01-15', $3),
          ($1, $4, '2024-01-20', $5),
          ($1, $6, '2024-02-10', $3)
        ON CONFLICT (org_id, order_id) DO NOTHING
      `, [orgId, orderIds[0], custMap.get(customerNames[0]), orderIds[1], custMap.get(customerNames[1]), orderIds[2]]);
      console.log(`  Orders: ${orderIds.join(', ')}`);

      // Order items
      const productNamesForItems = company.productNames;

      await client.query(`
        INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
        VALUES
          ($1, $2, $3, 2, 1299.00),
          ($1, $2, $4, 5, 49.99),
          ($1, $5, $6, 10, 19.99),
          ($1, $7, $3, 1, 1299.00)
        ON CONFLICT (org_id, order_id, product_id) DO NOTHING
      `, [orgId, orderIds[0], prodMap.get(productNamesForItems[0]), prodMap.get(productNamesForItems[1]), orderIds[1], prodMap.get(productNamesForItems[2]), orderIds[2]]);
      console.log(`  Order items inserted`);

      console.log(`  ✅ ${company.name} (${orgId}) seeded in ${label}`);
    }
  } finally {
    await client.end();
  }
}

async function main() {
  console.log("🚀 Starting Step 07 seed...\n");

  console.log("ℹ️  D1 seeding: run via Wrangler or deployed Worker (see scripts/seed-d1.sql)");
  console.log("   Companies to create:");
  console.log(`   - ${COMPANY_A.name}: ${COMPANY_A.orgId} (${COMPANY_A.tier})`);
  console.log(`   - ${COMPANY_C.name}: ${COMPANY_C.orgId} (${COMPANY_C.tier})`);
  console.log(`   - ${COMPANY_B.name}: ${COMPANY_B.orgId} (${COMPANY_B.tier})`);
  console.log("   Members: admin_a, member_a (Company A), admin_c, member_c (Company C), admin_b (Company B)");
  if (process.env.COMPANY_A_ORG_ID || process.env.COMPANY_B_ORG_ID || process.env.COMPANY_C_ORG_ID) {
    console.log("   Using real org IDs from environment variables");
  }

  if (!DATABASE_URL) {
    console.error("❌ DATABASE_URL not set");
    process.exit(1);
  }

  if (!STEP_7_DATABASE_URL_ENTERPRISE) {
    console.error("❌ STEP_7_DATABASE_URL_ENTERPRISE not set");
    process.exit(1);
  }

  // Seed shared Neon (Company A AND Company C - both shared tier)
  await seedNeon(DATABASE_URL, "Shared Neon Database", [COMPANY_A, COMPANY_C]);

  // Seed enterprise Neon (Company B only)
  await seedNeon(STEP_7_DATABASE_URL_ENTERPRISE, "Enterprise Neon Database", [COMPANY_B]);

  console.log("\n🎉 Seeding completed!");
  console.log("\n📋 Summary:");
  console.log(`  Company A (${COMPANY_A.orgId}) → Shared Neon + D1`);
  console.log(`  Company C (${COMPANY_C.orgId}) → Shared Neon + D1`);
  console.log(`  Company B (${COMPANY_B.orgId}) → Enterprise Neon + D1`);
  console.log("\nNext: Deploy Worker, then seed D1 via Wrangler (scripts/seed-d1.sql)");
}

main().catch(err => {
  console.error("\n💥 Seed failed:", err);
  process.exit(1);
});