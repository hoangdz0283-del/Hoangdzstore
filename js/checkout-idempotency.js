(function (global) {
    "use strict";

    const PREFIX = "hoangdz_checkout_attempt";
    const KEY_PATTERN = /^[\w.:-]{8,128}$/;

    function storageKey(userId) {
        if (!Number.isSafeInteger(userId) || userId <= 0) {
            throw new TypeError("A signed-in user is required for checkout.");
        }
        return `${PREFIX}:${userId}`;
    }

    function orderStorageKey(userId) {
        return `${storageKey(userId)}:order`;
    }

    function paymentStorageKey(userId, orderId) {
        if (!Number.isSafeInteger(orderId) || orderId <= 0) {
            throw new TypeError("A valid order is required for payment.");
        }
        return `${storageKey(userId)}:payment:${orderId}`;
    }

    function getKey(userId) {
        const key = storageKey(userId);
        const existing = global.localStorage.getItem(key);
        if (existing && KEY_PATTERN.test(existing)) return existing;
        const created = global.crypto.randomUUID();
        if (!KEY_PATTERN.test(created)) {
            throw new Error("Unable to create a valid checkout attempt identifier.");
        }
        global.localStorage.setItem(key, created);
        return created;
    }

    async function getDraftKey(userId, order) {
        const slot = storageKey(userId) + ":draft";
        const hash = await global.crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(order)));
        const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
        const [savedFingerprint, savedKey] = (global.localStorage.getItem(slot) || "").split("/");
        if (savedFingerprint === fingerprint && KEY_PATTERN.test(savedKey || "")) return savedKey;
        const key = global.crypto.randomUUID();
        global.localStorage.setItem(slot, fingerprint + "/" + key);
        return key;
    }

    function finishDraft(userId, key) {
        const slot = storageKey(userId) + ":draft";
        if (global.localStorage.getItem(slot)?.endsWith("/" + key)) global.localStorage.removeItem(slot);
    }

    function getOrderId(userId) {
        const value = Number(global.localStorage.getItem(orderStorageKey(userId)));
        return Number.isSafeInteger(value) && value > 0 ? value : null;
    }

    function setOrderId(userId, orderId) {
        if (!Number.isSafeInteger(orderId) || orderId <= 0) {
            throw new TypeError("A valid order is required for checkout resume.");
        }
        global.localStorage.setItem(orderStorageKey(userId), String(orderId));
    }

    function getPaymentKey(userId, orderId) {
        const key = paymentStorageKey(userId, orderId);
        const existing = global.localStorage.getItem(key);
        if (existing && KEY_PATTERN.test(existing)) return existing;
        const created = global.crypto.randomUUID();
        if (!KEY_PATTERN.test(created)) {
            throw new Error("Unable to create a valid payment attempt identifier.");
        }
        global.localStorage.setItem(key, created);
        return created;
    }

    function clearPaymentKey(userId, orderId) {
        global.localStorage.removeItem(paymentStorageKey(userId, orderId));
    }

    function clear(userId) {
        const orderId = getOrderId(userId);
        global.localStorage.removeItem(storageKey(userId));
        global.localStorage.removeItem(orderStorageKey(userId));
        if (orderId) clearPaymentKey(userId, orderId);
    }

    global.HOANGDZCheckoutIdempotency = Object.freeze({
        getKey,
        getDraftKey,
        finishDraft,
        getOrderId,
        setOrderId,
        getPaymentKey,
        clearPaymentKey,
        clear
    });
})(window);
