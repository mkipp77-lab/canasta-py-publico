import test from "node:test";
import assert from "node:assert/strict";
import { createReceiptDebug } from "./receiptDebug.js";

test("createReceiptDebug collects steps and sanitizes detail", async () => {
  /** @type {Array<Record<string, unknown>>} */
  const streamed = [];
  const dbg = createReceiptDebug({
    scanId: "scan-1",
    userId: "12345678-aaaa-bbbb-cccc-dddddddddddd",
    onDebug: (ev) => {
      streamed.push(ev);
    },
  });

  await dbg.log("pass1.regex", {
    lines: 6,
    code_hints: 32,
    sample: [{ code: "1", name: "x".repeat(100) }],
    nested: { a: 1 },
  });

  const summary = dbg.summary();
  assert.equal(summary.count, 1);
  assert.equal(summary.last_step, "pass1.regex");
  assert.equal(summary.steps[0].detail.lines, 6);
  assert.equal(streamed.length, 1);
  assert.equal(streamed[0].type, "debug");
  assert.equal(streamed[0].step, "pass1.regex");
});
