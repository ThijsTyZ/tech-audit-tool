BEGIN;

CREATE TABLE orders (
  id UUID PRIMARY KEY,
  customer_id UUID NOT NULL,
  quantity INT NOT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers (id)
);

CREATE INDEX orders_customer_id_index ON orders (customer_id);

COMMIT;
