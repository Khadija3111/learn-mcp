#!/usr/bin/env node
/**
 * Generate staging data for flat_sales table.
 * Outputs SQL INSERT statements and prints expected totals for verification.
 *
 * Data plan:
 * - Table: staging.flat_sales
 * - Columns: row_id (identity), org_id, order_id, order_date, customer_name,
 *            customer_email, customer_city, product_name, category, unit_price NUMERIC(12,2), quantity INT
 * - org_id = 'demo'
 * - One year of realistic orders (2024-01-01 to 2024-12-31)
 * - Customers repeat across orders
 * - Exactly 3 rows have two products in product_name (e.g., 'Mouse, Keyboard')
 *   with quantity 1 and unit_price NULL; 1NF migration will split these
 * - Each product has ONE fixed price (no variance)
 * - No product appears twice in the same order
 * - Exactly one customer moves city mid-year
 */

import { writeFileSync } from 'fs';
import { join } from 'path';

// Seed for reproducibility
function mulberry32(a) {
  return function() {
    let t = a += 0x6D2B79F5;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(0xDEADBEEF);

// Configuration
const ORG_ID = 'demo';
const START_DATE = new Date('2024-01-01');
const END_DATE = new Date('2024-12-31');
const DAYS_IN_YEAR = 366; // 2024 is leap year

// Customer pool - one customer (Alice Chen) moves mid-year
const CUSTOMERS = [
  { name: 'Alice Chen', email: 'alice.chen@example.com', city: 'Seattle', movedCity: 'Tacoma', moveDate: '2024-07-01' },
  { name: 'Bob Martinez', email: 'bob.martinez@example.com', city: 'Austin' },
  { name: 'Carol Williams', email: 'carol.williams@example.com', city: 'Denver' },
  { name: 'David Kim', email: 'david.kim@example.com', city: 'Boston' },
  { name: 'Eva Rodriguez', email: 'eva.rodriguez@example.com', city: 'Miami' },
  { name: 'Frank Liu', email: 'frank.liu@example.com', city: 'San Francisco' },
  { name: 'Grace Patel', email: 'grace.patel@example.com', city: 'Chicago' },
  { name: 'Henry Brown', email: 'henry.brown@example.com', city: 'Atlanta' },
  { name: 'Iris Chang', email: 'iris.chang@example.com', city: 'Portland' },
  { name: 'Jack Wilson', email: 'jack.wilson@example.com', city: 'Phoenix' },
];

// Products by category - each has ONE fixed price
const PRODUCTS = {
  'Electronics': [
    { name: 'Wireless Mouse', price: 29.99 },
    { name: 'Mechanical Keyboard', price: 129.99 },
    { name: 'USB-C Hub', price: 49.99 },
    { name: 'Monitor Stand', price: 39.99 },
    { name: 'Webcam 1080p', price: 79.99 },
  ],
  'Office Supplies': [
    { name: 'Notebook A5', price: 12.99 },
    { name: 'Gel Pen Pack', price: 8.99 },
    { name: 'Sticky Notes', price: 5.99 },
    { name: 'Desk Organizer', price: 24.99 },
  ],
  'Accessories': [
    { name: 'Laptop Sleeve 13"', price: 34.99 },
    { name: 'Cable Organizer', price: 15.99 },
    { name: 'Blue Light Glasses', price: 22.99 },
  ],
};

// Flatten products for easy picking
const ALL_PRODUCTS = Object.entries(PRODUCTS).flatMap(([category, products]) =>
  products.map(p => ({ ...p, category }))
);

// Product name -> fixed price lookup
const PRODUCT_PRICES = new Map(ALL_PRODUCTS.map(p => [p.name, p.price]));

// Generate a random date in 2024
function randomDate() {
  const dayOffset = Math.floor(rand() * DAYS_IN_YEAR);
  const date = new Date(START_DATE);
  date.setDate(date.getDate() + dayOffset);
  return date.toISOString().split('T')[0]; // YYYY-MM-DD
}

// Compare dates
function isBefore(dateA, dateB) {
  return dateA < dateB;
}

// Generate orders
const orders = [];
let orderId = 1;
let rowId = 1;

const NUM_ORDERS = 200;
const MULTI_PRODUCT_ROWS = 3;
let multiProductCount = 0;

// Track which products used in each order to avoid duplicates
function getAvailableProducts(excludeNames = []) {
  return ALL_PRODUCTS.filter(p => !excludeNames.includes(p.name));
}

for (let i = 0; i < NUM_ORDERS; i++) {
  const customer = CUSTOMERS[Math.floor(rand() * CUSTOMERS.length)];
  const orderDate = randomDate();
  const numItems = 1 + Math.floor(rand() * 3); // 1-3 items per order

  const usedProducts = new Set();

  for (let j = 0; j < numItems; j++) {
    const isMultiProduct = multiProductCount < MULTI_PRODUCT_ROWS && rand() < 0.15 && j < numItems - 1;

    if (isMultiProduct) {
      // Pick 2 distinct products not used in this order
      const available = getAvailableProducts([...usedProducts]);
      const p1 = available[Math.floor(rand() * available.length)];
      usedProducts.add(p1.name);
      const available2 = getAvailableProducts([...usedProducts]);
      const p2 = available2[Math.floor(rand() * available2.length)];
      usedProducts.add(p2.name);

      orders.push({
        rowId: rowId++,
        orgId: ORG_ID,
        orderId: `ORD-${String(orderId).padStart(5, '0')}`,
        orderDate,
        customerName: customer.name,
        customerEmail: customer.email,
        customerCity: isBefore(orderDate, customer.moveDate || '9999-12-31') ? customer.city : (customer.movedCity || customer.city),
        productName: `${p1.name}, ${p2.name}`,
        category: p1.category,
        unitPrice: null,
        quantity: 1,
      });
      multiProductCount++;
    } else {
      // Pick a product not used in this order
      const available = getAvailableProducts([...usedProducts]);
      const product = available[Math.floor(rand() * available.length)];
      usedProducts.add(product.name);

      // Determine city for this customer on this order date
      const city = isBefore(orderDate, customer.moveDate || '9999-12-31') ? customer.city : (customer.movedCity || customer.city);

      orders.push({
        rowId: rowId++,
        orgId: ORG_ID,
        orderId: `ORD-${String(orderId).padStart(5, '0')}`,
        orderDate,
        customerName: customer.name,
        customerEmail: customer.email,
        customerCity: city,
        productName: product.name,
        category: product.category,
        unitPrice: PRODUCT_PRICES.get(product.name),
        quantity: 1 + Math.floor(rand() * 3),
      });
    }
  }
  orderId++;
}

// Ensure exactly 3 multi-product rows
if (multiProductCount < MULTI_PRODUCT_ROWS) {
  console.warn(`Warning: Only generated ${multiProductCount} multi-product rows, expected ${MULTI_PRODUCT_ROWS}`);
}

// Calculate expected totals for verification
const distinctOrders = new Set(orders.map(o => o.orderId)).size;
const distinctCustomers = new Set(orders.map(o => o.customerEmail)).size;

// After 1NF splitting: each multi-product row becomes 2 rows
const linesAfterSplitting = orders.length + MULTI_PRODUCT_ROWS;

// Total revenue after splitting:
// - For normal rows: unit_price * quantity
// - For multi-product rows: split into 2 products, each quantity 1, at their fixed prices
let totalRevenue = 0;
for (const o of orders) {
  if (o.unitPrice !== null) {
    totalRevenue += o.unitPrice * o.quantity;
  } else {
    const [p1Name, p2Name] = o.productName.split(', ');
    totalRevenue += PRODUCT_PRICES.get(p1Name) + PRODUCT_PRICES.get(p2Name);
  }
}

// Print expected totals
console.log('='.repeat(60));
console.log('EXPECTED TOTALS (for verification in later steps)');
console.log('='.repeat(60));
console.log(`Organization: ${ORG_ID}`);
console.log(`Total rows in staging.flat_sales: ${orders.length}`);
console.log(`Distinct orders: ${distinctOrders}`);
console.log(`Distinct customers: ${distinctCustomers}`);
console.log(`Lines after 1NF splitting: ${linesAfterSplitting}`);
console.log(`Total revenue after splitting: $${totalRevenue.toFixed(2)}`);
console.log(`Multi-product rows (to be split): ${MULTI_PRODUCT_ROWS}`);
console.log('='.repeat(60));

// Show moved customer info
const movedCustomer = CUSTOMERS.find(c => c.movedCity);
if (movedCustomer) {
  console.log(`\n📍 Moved customer: ${movedCustomer.name} (${movedCustomer.email})`);
  console.log(`   Before ${movedCustomer.moveDate}: ${movedCustomer.city}`);
  console.log(`   On/after ${movedCustomer.moveDate}: ${movedCustomer.movedCity}`);
}

// Generate SQL
let sql = `-- Staging data for flat_sales
-- Generated by scripts/generate-sales.js
-- org_id = '${ORG_ID}', one year of orders (2024)
-- ${MULTI_PRODUCT_ROWS} rows have multi-product product_name with NULL unit_price (for 1NF demo)
-- Each product has ONE fixed price. No product appears twice in same order.
-- Alice Chen moves from Seattle to Tacoma on 2024-07-01

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category TEXT NOT NULL,
  unit_price NUMERIC(12,2),
  quantity INT NOT NULL CHECK (quantity > 0)
);

-- Indexes for common query patterns
CREATE INDEX IF NOT EXISTS idx_flat_sales_org_order ON staging.flat_sales (org_id, order_id);
CREATE INDEX IF NOT EXISTS idx_flat_sales_org_customer ON staging.flat_sales (org_id, customer_email);
CREATE INDEX IF NOT EXISTS idx_flat_sales_org_date ON staging.flat_sales (org_id, order_date);

`;

const values = orders.map(o => {
  const price = o.unitPrice === null ? 'NULL' : o.unitPrice.toFixed(2);
  return `  ('${o.orgId}', '${o.orderId}', '${o.orderDate}', '${o.customerName.replace(/'/g, "''")}', '${o.customerEmail}', '${o.customerCity.replace(/'/g, "''")}', '${o.productName.replace(/'/g, "''")}', '${o.category}', ${price}, ${o.quantity})`;
}).join(',\n');

sql += `INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
VALUES
${values};
`;

// Write to migration file
const migrationPath = join(process.cwd(), 'db', 'migrations', '001_staging_flat_sales.sql');
writeFileSync(migrationPath, sql);
console.log(`\n✅ Written to ${migrationPath}`);
console.log(`📊 ${orders.length} rows inserted`);

// Also print the multi-product rows for verification
console.log('\n--- Multi-product rows (unit_price NULL) ---');
orders.filter(o => o.unitPrice === null).forEach(o => {
  console.log(`  ${o.orderId}: ${o.productName} (category: ${o.category})`);
});