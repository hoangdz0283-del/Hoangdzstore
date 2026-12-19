ALTER TABLE orders
ADD COLUMN tracking_status TEXT
CHECK (
    tracking_status IS NULL
    OR tracking_status IN ('PLACE_ORDER', 'PREPARING', 'SHIPPED', 'DELIVERED')
);

ALTER TABLE orders ADD COLUMN place_order_at TEXT;
ALTER TABLE orders ADD COLUMN preparing_at TEXT;
ALTER TABLE orders ADD COLUMN shipped_at TEXT;
ALTER TABLE orders ADD COLUMN delivered_at TEXT;

UPDATE orders
SET tracking_status = CASE virtual_tracking_status
        WHEN 'order_confirmed' THEN 'PLACE_ORDER'
        WHEN 'processing' THEN 'PREPARING'
        WHEN 'packed' THEN 'PREPARING'
        WHEN 'in_transit' THEN 'SHIPPED'
        WHEN 'delivered' THEN 'DELIVERED'
        ELSE 'PLACE_ORDER'
    END,
    place_order_at = created_at
WHERE demo_checkout = 1;
