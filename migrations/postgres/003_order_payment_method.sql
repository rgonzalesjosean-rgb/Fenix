ALTER TABLE orders ADD COLUMN payment_method TEXT
  CHECK (payment_method IN ('Yape', 'Efectivo') OR payment_method IS NULL);
