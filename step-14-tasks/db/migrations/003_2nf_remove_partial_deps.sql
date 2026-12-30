-- 2NF: Remove partial dependencies
-- Separate orders, products, and order lines
-- org_id in every table and key

-- Orders table: one row per order (depends on full PK (org_id, order_id))
CREATE TABLE staging.orders_2nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

-- Products table: one row per product (depends on full PK (org_id, product_name))
CREATE TABLE staging.products_2nf (
  org_id TEXT NOT NULL,
  product_id BIGINT GENERATED ALWAYS AS IDENTITY,
  product_name TEXT NOT NULL,
  category TEXT NOT NULL,
  list_price NUMERIC(12,2) NOT NULL,
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, product_name)
);

-- Order items table: line items (depends on full PK (org_id, order_id, product_id))
CREATE TABLE staging.order_items_2nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  product_id BIGINT NOT NULL,
  quantity INT NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES staging.orders_2nf (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES staging.products_2nf (org_id, product_id)
);

-- Populate orders from 1NF
INSERT INTO staging.orders_2nf (org_id, order_id, order_date, customer_name, customer_email, customer_city)
SELECT org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM staging.orders_1nf
WHERE org_id = 'demo';

-- Populate products from 1NF order_items (distinct products with their fixed price)
INSERT INTO staging.products_2nf (org_id, product_name, category, list_price)
SELECT DISTINCT org_id, product_name, category, unit_price
FROM staging.order_items_1nf
WHERE org_id = 'demo';

-- Populate order_items_2nf by joining 1NF items to products_2nf
INSERT INTO staging.order_items_2nf (org_id, order_id, product_id, quantity, unit_price)
SELECT
  oi.org_id,
  oi.order_id,
  p.product_id,
  oi.quantity,
  oi.unit_price
FROM staging.order_items_1nf oi
JOIN staging.products_2nf p
  ON p.org_id = oi.org_id
  AND p.product_name = oi.product_name
WHERE oi.org_id = 'demo';