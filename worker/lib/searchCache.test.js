import test from "node:test";
import assert from "node:assert/strict";
import {
  TRENDS_CACHE_KIND,
  TRENDS_CACHE_DAYS,
  cacheKey,
  trendsCacheInvalidationKeys,
  invalidateTrendsCache,
} from "./searchCache.js";

test("trendsCacheInvalidationKeys is active schema × used day windows only", () => {
  const keys = trendsCacheInvalidationKeys();
  assert.equal(TRENDS_CACHE_KIND, "trends-v7");
  assert.deepEqual(TRENDS_CACHE_DAYS, ["2", "7", "14", "30", "90", "365"]);
  assert.equal(keys.length, TRENDS_CACHE_DAYS.length);
  assert.equal(keys.length, 6);
  for (const days of TRENDS_CACHE_DAYS) {
    assert.ok(keys.includes(cacheKey(TRENDS_CACHE_KIND, { days })));
  }
  // Legacy schemas are not wiped on every invalidate (TTL clears leftovers).
  assert.equal(
    keys.some((k) => k.includes("trends-v5") || k.includes("trends-v6")),
    false,
  );
});

test("invalidateTrendsCache deletes only the slim key set", async () => {
  /** @type {string[]} */
  const deleted = [];
  const env = {
    SEARCH_CACHE: {
      async delete(key) {
        deleted.push(key);
      },
    },
  };
  await invalidateTrendsCache(env);
  assert.equal(deleted.length, 6);
  assert.deepEqual(deleted.sort(), trendsCacheInvalidationKeys().slice().sort());
});

test("legacy kind args still target trends-v7 only", () => {
  assert.deepEqual(
    trendsCacheInvalidationKeys("trends-v6"),
    trendsCacheInvalidationKeys("trends-v7"),
  );
  assert.deepEqual(
    trendsCacheInvalidationKeys("trends-v5"),
    trendsCacheInvalidationKeys(),
  );
});
