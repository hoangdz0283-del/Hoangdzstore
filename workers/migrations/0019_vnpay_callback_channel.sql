ALTER TABLE vnpay_payment_events ADD COLUMN vnp_card_type TEXT;
ALTER TABLE vnpay_payment_events ADD COLUMN vnp_bank_code TEXT;
ALTER TABLE vnpay_payment_events ADD COLUMN callback_source TEXT CHECK (callback_source IN ('IPN', 'RETURN'));
