CREATE TABLE IF NOT EXISTS order_status_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    from_status TEXT CHECK (
        from_status IS NULL
        OR from_status IN ('pending', 'confirmed', 'preparing', 'shipping', 'delivered', 'cancelled')
    ),
    to_status TEXT NOT NULL CHECK (
        to_status IN ('pending', 'confirmed', 'preparing', 'shipping', 'delivered', 'cancelled')
    ),
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_role TEXT NOT NULL CHECK (actor_role IN ('customer', 'admin')),
    changed_at TEXT NOT NULL,
    event_description TEXT NOT NULL CHECK (length(event_description) BETWEEN 1 AND 500),
    event_key TEXT NOT NULL UNIQUE CHECK (length(event_key) BETWEEN 1 AND 200)
);

CREATE INDEX IF NOT EXISTS order_status_history_order_changed_idx
ON order_status_history(order_id, changed_at, id);
