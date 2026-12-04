ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_code_key;

CREATE TABLE IF NOT EXISTS order_code_sequences (
  month_key TEXT PRIMARY KEY,
  last_sequence INTEGER NOT NULL CHECK (last_sequence > 0)
);

INSERT INTO order_code_sequences (month_key, last_sequence)
SELECT TO_CHAR(created_at AT TIME ZONE 'America/Lima', 'YYYY-MM'), COUNT(*)::INTEGER
FROM orders
GROUP BY TO_CHAR(created_at AT TIME ZONE 'America/Lima', 'YYYY-MM')
ON CONFLICT (month_key) DO NOTHING;
