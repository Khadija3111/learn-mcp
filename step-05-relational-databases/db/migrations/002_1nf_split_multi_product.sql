-- 1NF: Split multi-product rows into individual product lines
-- Creates intermediate tables in staging schema
-- Prices come from fixed product prices (no MAX lookups needed)

-- Create 1NF tables
CREATE TABLE staging.orders_1nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE staging.order_items_1nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category TEXT NOT NULL,
  unit_price NUMERIC(12,2) NOT NULL,
  quantity INT NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, product_name)
);

-- Fixed product prices (matching generate-sales.js)
CREATE TEMP TABLE product_prices AS
SELECT * FROM (VALUES
  ('Wireless Mouse', 'Electronics', 29.99),
  ('Mechanical Keyboard', 'Electronics', 129.99),
  ('USB-C Hub', 'Electronics', 49.99),
  ('Monitor Stand', 'Electronics', 39.99),
  ('Webcam 1080p', 'Electronics', 79.99),
  ('Notebook A5', 'Office Supplies', 12.99),
  ('Gel Pen Pack', 'Office Supplies', 8.99),
  ('Sticky Notes', 'Office Supplies', 5.99),
  ('Desk Organizer', 'Office Supplies', 24.99),
  ('Laptop Sleeve 13"', 'Accessories', 34.99),
  ('Cable Organizer', 'Accessories', 15.99),
  ('Blue Light Glasses', 'Accessories', 22.99)
) AS t(product_name, category, unit_price);

-- Insert orders (one per distinct order_id)
INSERT INTO staging.orders_1nf (org_id, order_id, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT ON (org_id, order_id)
  org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM staging.flat_sales
WHERE org_id = 'demo'
ORDER BY org_id, order_id;

-- Insert order items: split multi-product rows, look up prices from fixed price table
INSERT INTO staging.order_items_1nf (org_id, order_id, product_name, category, unit_price, quantity)
SELECT
  fs.org_id,
  fs.order_id,
  trim(split_part(fs.product_name, ',', gs.n)) AS product_name,
  pp.category,
  pp.unit_price,
  CASE
    WHEN fs.unit_price IS NULL THEN 1
    ELSE fs.quantity
  END AS quantity
FROM staging.flat_sales fs
CROSS JOIN LATERAL generate_series(1,
  CASE
    WHEN fs.unit_price IS NULL THEN 2
    ELSE 1
  END
) AS gs(n)
JOIN product_prices pp
  ON pp.product_name = trim(split_part(fs.product_name, ',', gs.n))
WHERE fs.org_id = 'demo';