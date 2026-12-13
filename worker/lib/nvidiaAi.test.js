import assert from "node:assert/strict";
import { test } from "node:test";
import {
  nvidiaConfigured,
  nvidiaModel,
  nvidiaVisionModel,
  sniffImageMime,
  bufferToDataUrl,
} from "./nvidiaAi.js";
import { parseAiPickId } from "./aiMatch.js";

test("nvidiaConfigured detects key", () => {
  assert.equal(nvidiaConfigured({}), false);
  assert.equal(nvidiaConfigured({ NVIDIA_API_KEY: "  " }), false);
  assert.equal(nvidiaConfigured({ NVIDIA_API_KEY: "nvapi-test" }), true);
});

test("nvidiaModel default and override", () => {
  assert.match(nvidiaModel({}), /llama/i);
  assert.equal(nvidiaModel({ NVIDIA_MODEL: "meta/llama-3.3-70b-instruct" }), "meta/llama-3.3-70b-instruct");
});

test("nvidiaVisionModel defaults to Llama 3.2 Vision", () => {
  assert.equal(nvidiaVisionModel({}), "meta/llama-3.2-11b-vision-instruct");
  assert.equal(
    nvidiaVisionModel({ NVIDIA_VISION_MODEL: "meta/llama-3.2-90b-vision-instruct" }),
    "meta/llama-3.2-90b-vision-instruct",
  );
});

test("sniffImageMime and bufferToDataUrl", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).buffer;
  assert.equal(sniffImageMime(jpeg), "image/jpeg");
  assert.match(bufferToDataUrl(jpeg), /^data:image\/jpeg;base64,/);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
  assert.equal(sniffImageMime(png), "image/png");
});

test("parseAiPickId still works for nvidia-style JSON", () => {
  assert.equal(parseAiPickId('{"id": 2}'), 2);
  assert.equal(parseAiPickId('{"id": null}'), null);
  assert.equal(parseAiPickId("Here is the answer:\n{\"id\":0}\n"), 0);
});
