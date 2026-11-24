CREATE TABLE orders (
  id INT PRIMARY KEY,
  customer_id INT NOT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers (id)
);

INSERT INTO order_statuses (name) VALUES ('open');
INSERT INTO order_statuses (name) VALUES ('shipped');
