ALTER TABLE orders ADD COLUMN pickup_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN delivery_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN receipt_type TEXT NOT NULL DEFAULT ''
  CHECK (receipt_type IN ('', 'Boleta', 'Factura'));

UPDATE orders SET pickup_phone = customer_phone WHERE pickup_phone = '';
UPDATE orders SET delivery_phone = customer_phone WHERE delivery_phone = '';
