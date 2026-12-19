ALTER TABLE orders
ADD COLUMN demo_checkout INTEGER NOT NULL DEFAULT 0
CHECK (demo_checkout IN (0, 1));

ALTER TABLE orders
ADD COLUMN shipping_method TEXT
CHECK (shipping_method IS NULL OR shipping_method IN ('standard', 'express', 'same_day'));

ALTER TABLE orders
ADD COLUMN shipping_fee INTEGER NOT NULL DEFAULT 0
CHECK (shipping_fee >= 0);

ALTER TABLE orders
ADD COLUMN demo_payment_brand TEXT
CHECK (demo_payment_brand IS NULL OR demo_payment_brand IN ('visa', 'mastercard'));

ALTER TABLE orders
ADD COLUMN demo_payment_result TEXT
CHECK (demo_payment_result IS NULL OR demo_payment_result IN ('DEMO_SUCCESS', 'DEMO_FAILED'));

ALTER TABLE orders
ADD COLUMN virtual_tracking_code TEXT;

CREATE UNIQUE INDEX orders_virtual_tracking_code_unique_idx
ON orders(virtual_tracking_code)
WHERE virtual_tracking_code IS NOT NULL;

ALTER TABLE orders
ADD COLUMN virtual_tracking_status TEXT
CHECK (
    virtual_tracking_status IS NULL
    OR virtual_tracking_status IN ('order_confirmed', 'processing', 'packed', 'in_transit', 'delivered')
);
