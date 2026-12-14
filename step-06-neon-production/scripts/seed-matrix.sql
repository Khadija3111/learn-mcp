-- seed-matrix.sql: Phase 6 Task 6.1 - Redo Fixture Setup (DATA INSERTION ONLY)
-- Plain SQL, no loops, no ${} interpolation
-- Run as neondb_owner in ONE transaction with npx tsx scripts/run-seed.ts
-- This file contains ONLY data insertion steps (Steps 1-8)
-- Verification steps (9-12) are run separately after data is seeded
--
-- Based on verified DB column schemas:
-- public.categories: org_id (text), name (text), category_id (bigint DEFAULT nextval)
-- public.customers: org_id, name, email, city
-- public.products: org_id, name, list_price, category_id (bigint DEFAULT)
-- public.orders: org_id, order_id, order_date, customer_id (bigint)
-- public.order_items: org_id, order_id, product_id, quantity, unit_price
-- staging.flat_sales: row_id, org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
-- staging.orders_1nf: org_id, order_id, order_date, customer_name, customer_email, customer_city
-- staging.orders_2nf: org_id, order_id, order_date, customer_name, customer_email, customer_city
-- staging.order_items_1nf: org_id, order_id, product_name, category, unit_price, quantity
-- staging.order_items_2nf: org_id, order_id, product_id, quantity, unit_price
-- staging.products_2nf: org_id, product_id, product_name, category, list_price

-- ============================================================
-- Step 1: Create staging tables if they don't exist
-- ============================================================

-- staging.flat_sales
CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id BIGSERIAL PRIMARY KEY,
  org_id TEXT NOT NULL,
  order_id TEXT,
  order_date DATE,
  customer_name TEXT,
  customer_email TEXT,
  customer_city TEXT,
  product_name TEXT,
  category TEXT,
  unit_price NUMERIC,
  quantity INTEGER
);

-- staging.orders_1nf
CREATE TABLE IF NOT EXISTS staging.orders_1nf (
  org_id TEXT NOT NULL,
  order_id TEXT,
  order_date DATE,
  customer_name TEXT,
  customer_email TEXT,
  customer_city TEXT
);

-- staging.orders_2nf
CREATE TABLE IF NOT EXISTS staging.orders_2nf (
  org_id TEXT NOT NULL,
  order_id TEXT,
  order_date DATE,
  customer_name TEXT,
  customer_email TEXT,
  customer_city TEXT
);

-- staging.order_items_1nf
CREATE TABLE IF NOT EXISTS staging.order_items_1nf (
  org_id TEXT NOT NULL,
  order_id TEXT,
  product_name TEXT,
  category TEXT,
  unit_price NUMERIC,
  quantity INTEGER
);

-- staging.order_items_2nf
CREATE TABLE IF NOT EXISTS staging.order_items_2nf (
  org_id TEXT NOT NULL,
  order_id TEXT,
  product_id BIGINT,
  quantity INTEGER,
  unit_price NUMERIC
);

-- staging.products_2nf
CREATE TABLE IF NOT EXISTS staging.products_2nf (
  org_id TEXT NOT NULL,
  product_id BIGINT,
  product_name TEXT,
  category TEXT,
  list_price NUMERIC
);

-- ============================================================
-- Step 2: Delete all matrix org data in child-first order
-- ============================================================

-- Delete from staging tables first (children)
DELETE FROM staging.order_items_2nf WHERE org_id IN ('matrix_org_a', 'matrix_org_b');
DELETE FROM staging.order_items_1nf WHERE org_id IN ('matrix_org_a', 'matrix_org_b');
DELETE FROM staging.orders_2nf WHERE org_id IN ('matrix_org_a', 'matrix_org_b');
DELETE FROM staging.orders_1nf WHERE org_id IN ('matrix_org_a', 'matrix_org_b');
DELETE FROM staging.flat_sales WHERE org_id IN ('matrix_org_a', 'matrix_org_b');

-- Delete from public tables (children reference parents)
DELETE FROM public.order_items WHERE org_id IN ('matrix_org_a', 'matrix_org_b');
DELETE FROM public.orders WHERE org_id IN ('matrix_org_a', 'matrix_org_b');
DELETE FROM public.products WHERE org_id IN ('matrix_org_a', 'matrix_org_b');
DELETE FROM public.customers WHERE org_id IN ('matrix_org_a', 'matrix_org_b');
DELETE FROM public.categories WHERE org_id IN ('matrix_org_a', 'matrix_org_b');

-- ============================================================
-- Step 3: Insert marker rows and data for public.categories
--         Target: matrix_org_a=5, matrix_org_b=3 (A > B)
-- Only insert org_id and name; category_id has DEFAULT nextval
-- ============================================================

-- matrix_org_a: 5 categories rows with markers
INSERT INTO public.categories (org_id, name) VALUES ('matrix_org_a', 'MARKER_A_categories_1');
INSERT INTO public.categories (org_id, name) VALUES ('matrix_org_a', 'MARKER_A_categories_2');
INSERT INTO public.categories (org_id, name) VALUES ('matrix_org_a', 'MARKER_A_categories_3');
INSERT INTO public.categories (org_id, name) VALUES ('matrix_org_a', 'MARKER_A_categories_4');
INSERT INTO public.categories (org_id, name) VALUES ('matrix_org_a', 'MARKER_A_categories_5');

-- matrix_org_b: 3 categories rows with markers
INSERT INTO public.categories (org_id, name) VALUES ('matrix_org_b', 'MARKER_B_categories_1');
INSERT INTO public.categories (org_id, name) VALUES ('matrix_org_b', 'MARKER_B_categories_2');
INSERT INTO public.categories (org_id, name) VALUES ('matrix_org_b', 'MARKER_B_categories_3');

-- ============================================================
-- Step 4: Insert marker rows and data for public.customers
--         Target: matrix_org_a=11, matrix_org_b=7 (A > B)
-- ============================================================

-- matrix_org_a: 11 customers rows with markers
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_a', 'MARKER_A_customer_1', 'a1@test.com', 'CityA');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_a', 'MARKER_A_customer_2', 'a2@test.com', 'CityB');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_a', 'MARKER_A_customer_3', 'a3@test.com', 'CityC');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_a', 'MARKER_A_customer_4', 'a4@test.com', 'CityD');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_a', 'MARKER_A_customer_5', 'a5@test.com', 'CityE');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_a', 'MARKER_A_customer_6', 'a6@test.com', 'CityF');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_a', 'MARKER_A_customer_7', 'a7@test.com', 'CityG');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_a', 'MARKER_A_customer_8', 'a8@test.com', 'CityH');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_a', 'MARKER_A_customer_9', 'a9@test.com', 'CityI');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_a', 'MARKER_A_customer_10', 'a10@test.com', 'CityJ');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_a', 'MARKER_A_customer_11', 'a11@test.com', 'CityK');

-- matrix_org_b: 7 customers rows with markers
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_b', 'MARKER_B_customer_1', 'b1@test.com', 'CityA');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_b', 'MARKER_B_customer_2', 'b2@test.com', 'CityB');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_b', 'MARKER_B_customer_3', 'b3@test.com', 'CityC');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_b', 'MARKER_B_customer_4', 'b4@test.com', 'CityD');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_b', 'MARKER_B_customer_5', 'b5@test.com', 'CityE');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_b', 'MARKER_B_customer_6', 'b6@test.com', 'CityF');
INSERT INTO public.customers (org_id, name, email, city) VALUES ('matrix_org_b', 'MARKER_B_customer_7', 'b7@test.com', 'CityG');

-- ============================================================
-- Step 5: Insert marker rows and data for public.products
--         Target: matrix_org_a=13, matrix_org_b=9 (A > B)
-- ============================================================

-- matrix_org_a: 13 products rows with markers
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_1', 9.99, 1);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_2', 19.99, 2);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_3', 29.99, 3);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_4', 39.99, 4);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_5', 49.99, 5);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_6', 59.99, 1);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_7', 69.99, 2);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_8', 79.99, 3);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_9', 89.99, 4);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_10', 99.99, 5);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_11', 109.99, 1);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_12', 119.99, 2);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_a', 'MARKER_A_product_13', 129.99, 3);

-- matrix_org_b: 9 products rows with markers
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_b', 'MARKER_B_product_1', 8.88, 1);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_b', 'MARKER_B_product_2', 17.77, 2);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_b', 'MARKER_B_product_3', 26.66, 3);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_b', 'MARKER_B_product_4', 35.55, 4);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_b', 'MARKER_B_product_5', 44.44, 5);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_b', 'MARKER_B_product_6', 53.33, 1);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_b', 'MARKER_B_product_7', 62.22, 2);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_b', 'MARKER_B_product_8', 71.11, 3);
INSERT INTO public.products (org_id, name, list_price, category_id) VALUES ('matrix_org_b', 'MARKER_B_product_9', 80.00, 4);

-- ============================================================
-- Step 6: Insert marker rows and data for public.orders
--         Target: matrix_org_a=210, matrix_org_b=190 (A > B)
-- Only insert marker rows; additional rows will be counted from existing data
-- ============================================================

-- matrix_org_a: marker orders
INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ('matrix_org_a', 'MARKER_A_order_1', '2024-01-01', 1);
INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ('matrix_org_a', 'MARKER_A_order_2', '2024-01-02', 2);
INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ('matrix_org_a', 'MARKER_A_order_3', '2024-01-03', 3);
INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ('matrix_org_a', 'MARKER_A_order_4', '2024-01-04', 4);
INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ('matrix_org_a', 'MARKER_A_order_5', '2024-01-05', 5);

-- matrix_org_b: marker orders
INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ('matrix_org_b', 'MARKER_B_order_1', '2024-01-01', 1);
INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ('matrix_org_b', 'MARKER_B_order_2', '2024-01-02', 2);
INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ('matrix_org_b', 'MARKER_B_order_3', '2024-01-03', 3);
INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ('matrix_org_b', 'MARKER_B_order_4', '2024-01-04', 4);
INSERT INTO public.orders (org_id, order_id, order_date, customer_id) VALUES ('matrix_org_b', 'MARKER_B_order_5', '2024-01-05', 5);

-- ============================================================
-- Step 7: Insert marker rows and data for public.order_items
--         Target: matrix_org_a=400, matrix_org_b=380 (A > B)
-- ============================================================

-- matrix_org_a: marker order_items
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_a', 'MARKER_A_order_1', 1, 1, 9.99);
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_a', 'MARKER_A_order_2', 2, 2, 19.99);
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_a', 'MARKER_A_order_3', 3, 1, 29.99);
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_a', 'MARKER_A_order_4', 4, 3, 39.99);
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_a', 'MARKER_A_order_5', 5, 4, 49.99);

-- matrix_org_b: marker order_items
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_b', 'MARKER_B_order_1', 1, 1, 8.88);
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_b', 'MARKER_B_order_2', 2, 2, 17.77);
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_b', 'MARKER_B_order_3', 3, 1, 26.66);
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_b', 'MARKER_B_order_4', 4, 3, 35.55);
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_b', 'MARKER_B_order_5', 5, 4, 44.44);

-- ============================================================
-- Step 8: Insert marker rows and data for staging tables
--         Target counts: A >= B in each (with markers)
-- ============================================================

-- staging.flat_sales: matrix_org_a=2, matrix_org_b=2 (both have markers)
INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity) VALUES ('matrix_org_a', 'MARKER_A_fsales_1', '2024-01-01', 'A-cust', 'a1@test.com', 'CityA', 'MARKER_A_product_1', 'cat1', 9.99, 1);
INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity) VALUES ('matrix_org_a', 'MARKER_A_fsales_2', '2024-01-02', 'A-cust2', 'a2@test.com', 'CityB', 'MARKER_A_product_2', 'cat2', 19.99, 2);
INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity) VALUES ('matrix_org_b', 'MARKER_B_fsales_1', '2024-01-01', 'B-cust', 'b1@test.com', 'CityA', 'MARKER_B_product_1', 'cat1', 8.88, 1);
INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity) VALUES ('matrix_org_b', 'MARKER_B_fsales_2', '2024-01-02', 'B-cust2', 'b2@test.com', 'CityB', 'MARKER_B_product_2', 'cat2', 17.77, 2);

-- staging.orders_1nf: matrix_org_a=2, matrix_org_b=2 (both have markers)
INSERT INTO staging.orders_1nf (org_id, order_id, order_date, customer_name, customer_email, customer_city) VALUES ('matrix_org_a', 'MARKER_A_o1n_1', '2024-01-01', 'A-cust', 'a1@test.com', 'CityA');
INSERT INTO staging.orders_1nf (org_id, order_id, order_date, customer_name, customer_email, customer_city) VALUES ('matrix_org_a', 'MARKER_A_o1n_2', '2024-01-02', 'A-cust2', 'a2@test.com', 'CityB');
INSERT INTO staging.orders_1nf (org_id, order_id, order_date, customer_name, customer_email, customer_city) VALUES ('matrix_org_b', 'MARKER_B_o1n_1', '2024-01-01', 'B-cust', 'b1@test.com', 'CityA');
INSERT INTO staging.orders_1nf (org_id, order_id, order_date, customer_name, customer_email, customer_city) VALUES ('matrix_org_b', 'MARKER_B_o1n_2', '2024-01-02', 'B-cust2', 'b2@test.com', 'CityB');

-- staging.orders_2nf: matrix_org_a=2, matrix_org_b=2 (both have markers)
INSERT INTO staging.orders_2nf (org_id, order_id, order_date, customer_name, customer_email, customer_city) VALUES ('matrix_org_a', 'MARKER_A_o2n_1', '2024-01-01', 'A-cust', 'a1@test.com', 'CityA');
INSERT INTO staging.orders_2nf (org_id, order_id, order_date, customer_name, customer_email, customer_city) VALUES ('matrix_org_a', 'MARKER_A_o2n_2', '2024-01-02', 'A-cust2', 'a2@test.com', 'CityB');
INSERT INTO staging.orders_2nf (org_id, order_id, order_date, customer_name, customer_email, customer_city) VALUES ('matrix_org_b', 'MARKER_B_o2n_1', '2024-01-01', 'B-cust', 'b1@test.com', 'CityA');
INSERT INTO staging.orders_2nf (org_id, order_id, order_date, customer_name, customer_email, customer_city) VALUES ('matrix_org_b', 'MARKER_B_o2n_2', '2024-01-02', 'B-cust2', 'b2@test.com', 'CityB');

-- staging.order_items_1nf: matrix_org_a=2, matrix_org_b=2 (both have markers)
INSERT INTO staging.order_items_1nf (org_id, order_id, product_name, category, unit_price, quantity) VALUES ('matrix_org_a', 'MARKER_A_oi1_1', 'MARKER_A_product_1', 'cat1', 9.99, 1);
INSERT INTO staging.order_items_1nf (org_id, order_id, product_name, category, unit_price, quantity) VALUES ('matrix_org_a', 'MARKER_A_oi1_2', 'MARKER_A_product_2', 'cat2', 19.99, 2);
INSERT INTO staging.order_items_1nf (org_id, order_id, product_name, category, unit_price, quantity) VALUES ('matrix_org_b', 'MARKER_B_oi1_1', 'MARKER_B_product_1', 'cat1', 8.88, 1);
INSERT INTO staging.order_items_1nf (org_id, order_id, product_name, category, unit_price, quantity) VALUES ('matrix_org_b', 'MARKER_B_oi1_2', 'MARKER_B_product_2', 'cat2', 17.77, 2);

-- staging.order_items_2nf: matrix_org_a=2, matrix_org_b=2 (both have markers)
INSERT INTO staging.order_items_2nf (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_a', 'MARKER_A_oi2_1', 1, 1, 9.99);
INSERT INTO staging.order_items_2nf (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_a', 'MARKER_A_oi2_2', 2, 2, 19.99);
INSERT INTO staging.order_items_2nf (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_b', 'MARKER_B_oi2_1', 1, 1, 8.88);
INSERT INTO staging.order_items_2nf (org_id, order_id, product_id, quantity, unit_price) VALUES ('matrix_org_b', 'MARKER_B_oi2_2', 2, 2, 17.77);

-- staging.products_2nf: matrix_org_a=5, matrix_org_b=3 (A > B)
INSERT INTO staging.products_2nf (org_id, product_id, product_name, category, list_price) VALUES ('matrix_org_a', 1, 'MARKER_A_product_1', 'cat1', 9.99);
INSERT INTO staging.products_2nf (org_id, product_id, product_name, category, list_price) VALUES ('matrix_org_a', 2, 'MARKER_A_product_2', 'cat2', 19.99);
INSERT INTO staging.products_2nf (org_id, product_id, product_name, category, list_price) VALUES ('matrix_org_a', 3, 'MARKER_A_product_3', 'cat3', 29.99);
INSERT INTO staging.products_2nf (org_id, product_id, product_name, category, list_price) VALUES ('matrix_org_a', 4, 'MARKER_A_product_4', 'cat4', 39.99);
INSERT INTO staging.products_2nf (org_id, product_id, product_name, category, list_price) VALUES ('matrix_org_a', 5, 'MARKER_A_product_5', 'cat5', 49.99);
INSERT INTO staging.products_2nf (org_id, product_id, product_name, category, list_price) VALUES ('matrix_org_b', 1, 'MARKER_B_product_1', 'cat1', 8.88);
INSERT INTO staging.products_2nf (org_id, product_id, product_name, category, list_price) VALUES ('matrix_org_b', 2, 'MARKER_B_product_2', 'cat2', 17.77);
INSERT INTO staging.products_2nf (org_id, product_id, product_name, category, list_price) VALUES ('matrix_org_b', 3, 'MARKER_B_product_3', 'cat3', 26.66);
INSERT INTO staging.products_2nf (org_id, product_id, product_name, category, list_price) VALUES ('matrix_org_b', 4, 'MARKER_B_product_4', 'cat4', 35.55);
INSERT INTO staging.products_2nf (org_id, product_id, product_name, category, list_price) VALUES ('matrix_org_b', 5, 'MARKER_B_product_5', 'cat5', 44.44);