import test from "node:test";
import assert from "node:assert/strict";
import {
  MARKET_BG_KV_KEY,
  shapeMarketBgState,
  marketBgStatePublic,
  readMarketBgState,
  marketBgShouldInvalidateTrends,
} from "./marketRefreshBg.js";

test("shapeMarketBgState rejects junk and unknown status", () => {
  assert.equal(shapeMarketBgState(null), null);
  assert.equal(shapeMarketBgState("x"), null);
  assert.equal(shapeMarketBgState({}), null);
  assert.equal(shapeMarketBgState({ status: "weird" }), null);
});

test("shapeMarketBgState normalizes fields and caps attempted", () => {
  const state = shapeMarketBgState({
    status: "running",
    day: "2026-07-26",
    attempted: Array.from({ length: 350 }, (_, i) => `slug-${i}`),
    done: "7",
    ok: 5,
    failed: 2,
    total: "90",
    pending: 12,
    notified: 0,
    error: null,
  });
  assert.equal(state.status, "running");
  assert.equal(state.done, 7);
  assert.equal(state.ok, 5);
  assert.equal(state.failed, 2);
  assert.equal(state.total, 90);
  assert.equal(state.pending, 12);
  assert.equal(state.notified, false);
  assert.equal(state.attempted.length, 300);
  assert.equal(state.attempted[0], "slug-50");
});

test("marketBgStatePublic drops the attempted slug list", () => {
  const state = shapeMarketBgState({
    status: "pending",
    attempted: ["a", "b"],
    pending: 2,
  });
  const pub = marketBgStatePublic(state);
  assert.equal("attempted" in pub, false);
  assert.equal(pub.pending, 2);
  assert.equal(marketBgStatePublic(null), null);
});

test("readMarketBgState tolerates missing KV and bad JSON", async () => {
  assert.equal(await readMarketBgState({}), null);
  const kvBad = {
    get: async (key) => (key === MARKET_BG_KV_KEY ? "{not json" : null),
  };
  assert.equal(await readMarketBgState({ SEARCH_CACHE: kvBad }), null);
  const kvOk = {
    get: async () => JSON.stringify({ status: "done", ok: 3, done: 3 }),
  };
  const state = await readMarketBgState({ SEARCH_CACHE: kvOk });
  assert.equal(state.status, "done");
  assert.equal(state.ok, 3);
});

test("marketBgShouldInvalidateTrends only at end of run with work done", () => {
  // Mid-run chunk: remaining work → no invalidate (TTL covers freshness).
  assert.equal(
    marketBgShouldInvalidateTrends({ done: 12 }, { remaining: 40, attempted: 4 }),
    false,
  );
  // Final tick with progress this run → invalidate once.
  assert.equal(
    marketBgShouldInvalidateTrends({ done: 16 }, { remaining: 0, attempted: 4 }),
    true,
  );
  // No progress left and prior work in state → invalidate.
  assert.equal(
    marketBgShouldInvalidateTrends({ done: 80 }, { remaining: 0, attempted: 0 }),
    true,
  );
  // Empty start (nothing pending) → skip delete churn.
  assert.equal(
    marketBgShouldInvalidateTrends({ done: 0 }, { remaining: 0, attempted: 0 }),
    false,
  );
});
