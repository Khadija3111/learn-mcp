#!/usr/bin/env node
/**
 * Seed script: copies demo org's normalized data + staging.flat_sales into a target org.
 * Usage: node --env-file=.dev.vars scripts/seed-org.js <target_org_id>
 * Safe to run twice (idempotent).
 */

import { Pool } from 'pg';
import { readFileSync } from 'fs';

async function main() {
  const targetOrgId = process.argv[2];
  if (!targetOrgId) {
    console.error('Usage: node --env-file=.dev.vars scripts/seed-org.js <target_org_id>');
    console.error('');
    console.error('To find your org_id, run this D1 query after signing in:');
    console.error("  SELECT organizationId FROM member WHERE userId = 'YOUR_USER_ID' LIMIT 1;");
    console.error('');
    console.error('Your user_id comes from the JWT "sub" claim after authentication.');
    process.exit(1);
  }

  const migrateUrl = process.env.MIGRATE_DATABASE_URL;
  if (!migrateUrl) {
    console.error('❌ MIGRATE_DATABASE_URL not set in .dev.vars');
    process.exit(1);
  }

  const pool = new Pool({ connectionString: migrateUrl });

  try {
    const { rows: userRows } = await pool.query('SELECT current_user, current_database()');
    console.log(`🔗 Connected as: ${userRows[0].current_user} on ${userRows[0].current_database}`);

    // Verify demo org exists
    const demoCheck = await pool.query("SELECT COUNT(*) FROM public.customers WHERE org_id = 'demo'");
    if (demoCheck.rows[0].count === '0') {
      console.error('❌ Demo org not found. Run migrations first.');
      process.exit(1);
    }

    console.log(`🌱 Seeding org: ${targetOrgId}`);

    // Use a transaction for idempotency
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Categories
      console.log('  📁 Categories...');
      await client.query(`
        INSERT INTO public.categories (org_id, name)
        SELECT $1, name FROM public.categories WHERE org_id = 'demo'
        ON CONFLICT (org_id, name) DO NOTHING
      `, [targetOrgId]);

      // 2. Customers
      console.log('  👥 Customers...');
      await client.query(`
        INSERT INTO public.customers (org_id, name, email, city)
        SELECT $1, name, email, city FROM public.customers WHERE org_id = 'demo'
        ON CONFLICT (org_id, email) DO NOTHING
      `, [targetOrgId]);

      // 3. Products (need to map category_id to new org)
      console.log('  📦 Products...');
      await client.query(`
        INSERT INTO public.products (org_id, name, category_id, list_price)
        SELECT $1, p.name, c_new.category_id, p.list_price
        FROM public.products p
        JOIN public.categories c_old ON c_old.org_id = p.org_id AND c_old.category_id = p.category_id
        JOIN public.categories c_new ON c_new.org_id = $1 AND c_new.name = c_old.name
        WHERE p.org_id = 'demo'
        ON CONFLICT (org_id, name) DO NOTHING
      `, [targetOrgId]);

      // 4. Orders (need to map customer_id to new org)
      console.log('  📋 Orders...');
      await client.query(`
        INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
        SELECT $1, o.order_id, o.order_date, c_new.customer_id
        FROM public.orders o
        JOIN public.customers c_old ON c_old.org_id = o.org_id AND c_old.customer_id = o.customer_id
        JOIN public.customers c_new ON c_new.org_id = $1 AND c_new.email = c_old.email
        WHERE o.org_id = 'demo'
        ON CONFLICT (org_id, order_id) DO NOTHING
      `, [targetOrgId]);

      // 5. Order items (need to map product_id to new org)
      console.log('  📝 Order items...');
      await client.query(`
        INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
        SELECT $1, oi.order_id, p_new.product_id, oi.quantity, oi.unit_price
        FROM public.order_items oi
        JOIN public.products p_old ON p_old.org_id = oi.org_id AND p_old.product_id = oi.product_id
        JOIN public.products p_new ON p_new.org_id = $1 AND p_new.name = p_old.name
        JOIN public.orders o_new ON o_new.org_id = $1 AND o_new.order_id = oi.order_id
        WHERE oi.org_id = 'demo'
        ON CONFLICT (org_id, order_id, product_id) DO NOTHING
      `, [targetOrgId]);

      // 6. Staging flat_sales (for anomaly demos in target org)
      console.log('  📊 Staging flat_sales...');
      // Delete existing first for true idempotency (staging has no unique key)
      await client.query(`DELETE FROM staging.flat_sales WHERE org_id = $1`, [targetOrgId]);
      await client.query(`
        INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
        SELECT $1, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
        FROM staging.flat_sales
        WHERE org_id = 'demo'
      `, [targetOrgId]);

      await client.query('COMMIT');
      console.log('✅ Seed complete');

      // Verify counts
      const counts = await Promise.all([
        client.query("SELECT COUNT(*) FROM public.categories WHERE org_id = $1", [targetOrgId]),
        client.query("SELECT COUNT(*) FROM public.customers WHERE org_id = $1", [targetOrgId]),
        client.query("SELECT COUNT(*) FROM public.products WHERE org_id = $1", [targetOrgId]),
        client.query("SELECT COUNT(*) FROM public.orders WHERE org_id = $1", [targetOrgId]),
        client.query("SELECT COUNT(*) FROM public.order_items WHERE org_id = $1", [targetOrgId]),
        client.query("SELECT COUNT(*) FROM staging.flat_sales WHERE org_id = $1", [targetOrgId]),
        client.query("SELECT SUM(unit_price * quantity) FROM public.order_items WHERE org_id = $1", [targetOrgId]),
      ]);

      console.log('\n📊 Verification:');
      console.log(`   Categories: ${counts[0].rows[0].count}`);
      console.log(`   Customers: ${counts[1].rows[0].count}`);
      console.log(`   Products: ${counts[2].rows[0].count}`);
      console.log(`   Orders: ${counts[3].rows[0].count}`);
      console.log(`   Order items: ${counts[4].rows[0].count}`);
      console.log(`   Staging rows: ${counts[5].rows[0].count}`);
      console.log(`   Total revenue: $${counts[6].rows[0].sum}`);

    } finally {
      client.release();
    }

  } finally {
    await pool.end();
  }
}

main().catch(err => {
  console.error('💥 Seed failed:', err.message);
  process.exit(1);
});