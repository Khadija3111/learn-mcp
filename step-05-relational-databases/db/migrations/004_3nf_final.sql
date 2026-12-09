-- 3NF: Final normalized tables in public schema
-- org_id in every table and key from the start

-- Categories
CREATE TABLE public.categories (
  org_id TEXT NOT NULL,
  category_id BIGINT GENERATED ALWAYS AS IDENTITY,
  name TEXT NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

-- Customers
CREATE TABLE public.customers (
  org_id TEXT NOT NULL,
  customer_id BIGINT GENERATED ALWAYS AS IDENTITY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  city TEXT NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

-- Products
CREATE TABLE public.products (
  org_id TEXT NOT NULL,
  product_id BIGINT GENERATED ALWAYS AS IDENTITY,
  name TEXT NOT NULL,
  category_id BIGINT NOT NULL,
  list_price NUMERIC(12,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, category_id)
);

-- Orders
CREATE TABLE public.orders (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_id BIGINT NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, customer_id)
);

-- Order items (unit_price is the deliberate copy - price at time of order)
CREATE TABLE public.order_items (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  product_id BIGINT NOT NULL,
  quantity INT NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

-- Populate categories from 2NF products
INSERT INTO public.categories (org_id, name)
SELECT DISTINCT org_id, category
FROM staging.products_2nf
WHERE org_id = 'demo';

-- Populate customers from 2NF orders
-- Use latest order_date's city for each customer
-- Alice Chen moves from Seattle to Tacoma on 2024-07-01
WITH latest_city AS (
  SELECT
    org_id,
    customer_email,
    customer_name,
    customer_city,
    ROW_NUMBER() OVER (PARTITION BY org_id, customer_email ORDER BY order_date DESC) as rn
  FROM staging.orders_2nf
  WHERE org_id = 'demo'
)
INSERT INTO public.customers (org_id, name, email, city)
SELECT org_id, customer_name, customer_email, customer_city
FROM latest_city
WHERE rn = 1;

-- Populate products from 2NF
INSERT INTO public.products (org_id, name, category_id, list_price)
SELECT
  p.org_id,
  p.product_name,
  c.category_id,
  p.list_price
FROM staging.products_2nf p
JOIN public.categories c
  ON c.org_id = p.org_id
  AND c.name = p.category
WHERE p.org_id = 'demo';

-- Populate orders from 2NF
INSERT INTO public.orders (org_id, order_id, order_date, customer_id)
SELECT
  o.org_id,
  o.order_id,
  o.order_date,
  c.customer_id
FROM staging.orders_2nf o
JOIN public.customers c
  ON c.org_id = o.org_id
  AND c.email = o.customer_email
WHERE o.org_id = 'demo';

-- Populate order_items from 2NF
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT
  oi.org_id,
  oi.order_id,
  p.product_id,
  oi.quantity,
  oi.unit_price
FROM staging.order_items_2nf oi
JOIN public.products p
  ON p.org_id = oi.org_id
  AND p.product_id = oi.product_id
WHERE oi.org_id = 'demo';