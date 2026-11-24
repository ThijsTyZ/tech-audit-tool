BEGIN;

CREATE TABLE shipments (
  id INT PRIMARY KEY,
  order_id INT NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders (id)
);

CREATE INDEX shipments_order_id_index ON shipments (order_id);

INSERT INTO shipment_statuses (name) VALUES ('pending');
INSERT INTO shipment_statuses (name) VALUES ('delivered');

COMMIT;
