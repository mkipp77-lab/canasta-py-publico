import assert from "node:assert/strict";
import { test } from "node:test";
import {
  generateShareId,
  isValidShareId,
  normalizeSharePayload,
  normalizeShareSnapshot,
  sharePublicUrl,
  SHARE_RESULT_TTL_HOURS,
  SHARE_RESULT_TTL_SEC,
  SHARE_TTL_SEC,
} from "./shareLinks.js";

test("generateShareId is short alphanumeric", () => {
  const id = generateShareId();
  assert.equal(id.length, 6);
  assert.match(id, /^[23456789abcdefghjkmnpqrstuvwxyz]+$/);
  assert.notEqual(generateShareId(), generateShareId());
});

test("isValidShareId accepts short ids", () => {
  assert.equal(isValidShareId("x7k2m9"), true);
  assert.equal(isValidShareId("abc"), false);
  assert.equal(isValidShareId(""), false);
  assert.equal(isValidShareId("bad!id"), false);
});

test("normalizeSharePayload requires compare and q for explore", () => {
  assert.equal(normalizeSharePayload({ compare: "stock:123" }).ok, false);
  const ok = normalizeSharePayload({
    compare: "stock:123",
    q: "tomate kg",
    title: "Tomate",
    image: "https://cdn.example.com/t.jpg",
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.compare, "stock:123");
  assert.equal(ok.q, "tomate kg");
  assert.equal(ok.title, "Tomate");
  assert.equal(ok.image, "https://cdn.example.com/t.jpg");
  assert.equal(ok.snapshot, null);
});

test("normalizeSharePayload accepts product slug without q", () => {
  const ok = normalizeSharePayload({ compare: "leche-entera-1l" });
  assert.equal(ok.ok, true);
  assert.equal(ok.compare, "leche-entera-1l");
  assert.equal(ok.q, null);
});

test("normalizeSharePayload keeps explore/compare snapshot", () => {
  const ok = normalizeSharePayload({
    compare: "stock:123",
    q: "tomate",
    snapshot: {
      explore: {
        query: "tomate",
        candidates: [
          {
            store_id: "stock",
            external_id: "123",
            name: "Tomate",
            price_gs: 5000,
            image_url: "https://cdn.example.com/t.jpg",
          },
        ],
      },
      compare: {
        product_name: "Tomate",
        matches: [
          {
            store_id: "stock",
            external_id: "123",
            name: "Tomate",
            price_gs: 5000,
            is_source: true,
          },
          {
            store_id: "superseis",
            external_id: "9",
            name: "Tomate kg",
            price_gs: 4800,
          },
        ],
        savings_gs: 200,
      },
    },
  });
  assert.equal(ok.ok, true);
  assert.ok(ok.snapshot?.explore?.candidates?.length === 1);
  assert.ok(ok.snapshot?.compare?.matches?.length === 2);
  assert.equal(ok.snapshot.compare.cached, true);
  // Title + absolute image must be persisted even when only present on snapshot.
  assert.equal(ok.title, "Tomate");
  assert.equal(ok.image, "https://cdn.example.com/t.jpg");
});

test("normalizeSharePayload derives title+image from snapshot when omitted", () => {
  const ok = normalizeSharePayload({
    compare: "stock:99",
    q: "tomate kg",
    snapshot: {
      compare: {
        product_name: "TOMATE SANTA CRUZ",
        matches: [
          {
            store_id: "stock",
            external_id: "99",
            name: "TOMATE SANTA CRUZ",
            price_gs: 1000,
            is_source: true,
            image_url: "http://stock.com.py/images/thumbs/t.png",
          },
        ],
      },
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.title, "TOMATE SANTA CRUZ");
  assert.equal(ok.image, "https://stock.com.py/images/thumbs/t.png");
});

test("normalizeShareSnapshot drops empty junk", () => {
  assert.equal(normalizeShareSnapshot(null), null);
  assert.equal(normalizeShareSnapshot({ explore: { candidates: [] } }), null);
});

test("sharePublicUrl builds path-based link", () => {
  assert.equal(sharePublicUrl("AbC123"), "https://canastapy.com/c/abc123");
  assert.equal(
    sharePublicUrl("x7k2m9", "https://www.canastapy.com"),
    "https://www.canastapy.com/c/x7k2m9",
  );
});

test("SHARE_RESULT_TTL is 24 hours", () => {
  assert.equal(SHARE_RESULT_TTL_HOURS, 24);
  assert.equal(SHARE_RESULT_TTL_SEC, 24 * 60 * 60);
});

test("SHARE_TTL_SEC (KV link) is between 30 and 90 days", () => {
  assert.ok(SHARE_TTL_SEC >= 30 * 24 * 60 * 60);
  assert.ok(SHARE_TTL_SEC <= 90 * 24 * 60 * 60);
});
