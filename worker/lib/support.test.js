import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isValidSupportEmail,
  normalizeSupportEmail,
  sendSupportEmail,
} from "./support.js";

test("normalizeSupportEmail trims and lowercases", () => {
  assert.equal(normalizeSupportEmail("  Ana@Mail.COM "), "ana@mail.com");
  assert.equal(normalizeSupportEmail(""), "");
  assert.equal(normalizeSupportEmail(null), "");
});

test("isValidSupportEmail rejects empty and placeholders", () => {
  assert.equal(isValidSupportEmail(""), false);
  assert.equal(isValidSupportEmail("   "), false);
  assert.equal(isValidSupportEmail("sin-respuesta@canasta-py.local"), true); // shape ok; UI must not send it
  assert.equal(isValidSupportEmail("no-at-sign"), false);
  assert.equal(isValidSupportEmail("a@b"), false);
  assert.equal(isValidSupportEmail("user@example.com"), true);
  assert.equal(isValidSupportEmail("  User@Example.com  "), true);
});

test("sendSupportEmail requires email by default", async () => {
  const env = {
    RESEND_API_KEY: "re_test",
    SUPPORT_TO_EMAIL: "admin@example.com",
  };
  const missing = await sendSupportEmail(env, {
    name: "Ana",
    subject: "Hola",
    message: "Mensaje de prueba",
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 400);
  assert.match(missing.error, /correo/i);

  const bad = await sendSupportEmail(env, {
    name: "Ana",
    reply: "not-an-email",
    subject: "Hola",
    message: "Mensaje de prueba",
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);
  assert.match(bad.error, /válido/i);
});

test("sendSupportEmail requires name, subject and message", async () => {
  const env = {
    RESEND_API_KEY: "re_test",
    SUPPORT_TO_EMAIL: "admin@example.com",
  };

  const missingName = await sendSupportEmail(env, {
    reply: "ana@example.com",
    subject: "Hola",
    message: "Mensaje de prueba",
  });
  assert.equal(missingName.ok, false);
  assert.equal(missingName.status, 400);
  assert.match(missingName.error, /nombre/i);

  const missingSubject = await sendSupportEmail(env, {
    name: "Ana",
    reply: "ana@example.com",
    message: "Mensaje de prueba",
  });
  assert.equal(missingSubject.ok, false);
  assert.equal(missingSubject.status, 400);
  assert.match(missingSubject.error, /asunto/i);

  const missingMessage = await sendSupportEmail(env, {
    name: "Ana",
    reply: "ana@example.com",
    subject: "Hola",
  });
  assert.equal(missingMessage.ok, false);
  assert.equal(missingMessage.status, 400);
  assert.match(missingMessage.error, /mensaje/i);

  const blank = await sendSupportEmail(env, {
    name: "   ",
    reply: "ana@example.com",
    subject: "  ",
    message: "\n",
  });
  assert.equal(blank.ok, false);
  assert.equal(blank.status, 400);
  assert.match(blank.error, /nombre/i);
});

test("sendSupportEmail can skip email for internal reports", async () => {
  const env = {
    RESEND_API_KEY: "re_test",
    SUPPORT_TO_EMAIL: "admin@example.com",
  };
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (_url, init) => {
    captured = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: "msg_1" }),
    };
  };
  try {
    const result = await sendSupportEmail(
      env,
      {
        name: "Comparación",
        subject: "bad comparison",
        message: "detalle",
      },
      {
        requireEmail: false,
        meta: { ip: "1.2.3.4", country: "PY", userAgent: "TestAgent" },
      },
    );
    assert.equal(result.ok, true);
    assert.equal(captured.reply_to, undefined);
    assert.match(captured.text, /IP: 1\.2\.3\.4/);
    assert.match(captured.text, /País \(CF\): PY/);
    assert.match(captured.text, /User-Agent: TestAgent/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("sendSupportEmail sets reply_to only for real email", async () => {
  const env = {
    RESEND_API_KEY: "re_test",
    SUPPORT_TO_EMAIL: "admin@example.com",
  };
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (_url, init) => {
    captured = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: "msg_2" }),
    };
  };
  try {
    const result = await sendSupportEmail(env, {
      name: "Ana",
      reply: "Ana@Mail.com",
      subject: "Sugerencia",
      message: "Mejorar filtros",
    });
    assert.equal(result.ok, true);
    assert.equal(captured.reply_to, "ana@mail.com");
    assert.match(captured.text, /Responder a: ana@mail\.com/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
