CREATE TABLE orders_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  pickup_address TEXT NOT NULL,
  delivery_address TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  fee REAL NOT NULL CHECK (fee >= 0),
  status TEXT NOT NULL DEFAULT 'Pendiente'
    CHECK (status IN ('Pendiente', 'En camino', 'Entregado', 'Cancelado')),
  rider_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  payment_method TEXT CHECK (payment_method IN ('Yape', 'Efectivo') OR payment_method IS NULL)
);

INSERT INTO orders_new (
  id, code, customer_name, customer_phone, pickup_address, delivery_address,
  reference, description, fee, status, rider_id, created_at, delivered_at, payment_method
)
SELECT
  id, code, customer_name, customer_phone, pickup_address, delivery_address,
  reference, description, fee, status, rider_id, created_at, delivered_at, payment_method
FROM orders;

DROP TABLE orders;
ALTER TABLE orders_new RENAME TO orders;

CREATE INDEX idx_orders_rider_created ON orders(rider_id, created_at);
CREATE INDEX idx_orders_created ON orders(created_at);
CREATE INDEX idx_orders_status ON orders(status);

CREATE TABLE order_code_sequences (
  month_key TEXT PRIMARY KEY,
  last_sequence INTEGER NOT NULL CHECK (last_sequence > 0)
);

INSERT INTO order_code_sequences (month_key, last_sequence)
SELECT strftime('%Y-%m', created_at, '-5 hours'), COUNT(*)
FROM orders
GROUP BY strftime('%Y-%m', created_at, '-5 hours');
