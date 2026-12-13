/**
 * NVIDIA NIM free / build.nvidia.com OpenAI-compatible chat.
 * Prefer for product matching when NVIDIA_API_KEY is set.
 * Vision path uses a VLM (Llama 3.2 Vision) for /api/image-search.
 */

const NVIDIA_BASE = "https://integrate.api.nvidia.com/v1";
const NVCF_ASSETS_URL = "https://api.nvcf.nvidia.com/v2/nvcf/assets";
const DEFAULT_MODEL = "meta/llama-3.1-70b-instruct";
const DEFAULT_VISION_MODEL = "meta/llama-3.2-11b-vision-instruct";
/** Hard cap for Worker → NIM payloads. */
const MAX_VISION_IMAGE_BYTES = 2_500_000;
/**
 * Hosted NVIDIA rejects large inline base64; above this, upload via NVCF assets.
 * @see https://docs.api.nvidia.com/nim/reference/meta-llama-3_2-11b-vision-instruct-infer
 */
const NVCF_INLINE_MAX_BYTES = 170_000;

/**
 * @param {{ NVIDIA_API_KEY?: string, NVIDIA_MODEL?: string }} env
 */
export function nvidiaConfigured(env) {
  return Boolean(String(env?.NVIDIA_API_KEY || "").trim());
}

/**
 * @param {{ NVIDIA_API_KEY?: string, NVIDIA_MODEL?: string }} env
 */
export function nvidiaModel(env) {
  const m = String(env?.NVIDIA_MODEL || "").trim();
  return m || DEFAULT_MODEL;
}

/**
 * @param {{ NVIDIA_API_KEY?: string, NVIDIA_VISION_MODEL?: string }} env
 */
export function nvidiaVisionModel(env) {
  const m = String(env?.NVIDIA_VISION_MODEL || "").trim();
  return m || DEFAULT_VISION_MODEL;
}

/**
 * @param {ArrayBuffer|Uint8Array} buffer
 * @returns {string}
 */
export function sniffImageMime(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return "image/jpeg";
}

/**
 * @param {ArrayBuffer} buffer
 * @returns {string}
 */
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * @param {ArrayBuffer} buffer
 * @param {string} [mime]
 * @returns {string}
 */
export function bufferToDataUrl(buffer, mime) {
  const type = mime || sniffImageMime(buffer);
  return `data:${type};base64,${arrayBufferToBase64(buffer)}`;
}

/**
 * Upload image bytes to NVCF for large multimodal requests.
 * @param {string} apiKey
 * @param {ArrayBuffer} buffer
 * @param {string} mime
 * @returns {Promise<{ ok: true, assetId: string } | { ok: false, error: string }>}
 */
export async function uploadNvcfAsset(apiKey, buffer, mime) {
  const key = String(apiKey || "").trim();
  if (!key) return { ok: false, error: "NVIDIA_API_KEY unset" };
  const contentType = mime || "image/jpeg";
  const description = "canastapy-image-search";

  try {
    const createRes = await fetch(NVCF_ASSETS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ contentType, description }),
    });
    const createRaw = await createRes.text();
    if (!createRes.ok) {
      return { ok: false, error: `nvcf_create_${createRes.status}:${createRaw.slice(0, 140)}` };
    }
    let created;
    try {
      created = JSON.parse(createRaw);
    } catch {
      return { ok: false, error: "nvcf_create_bad_json" };
    }
    const uploadUrl = String(created?.uploadUrl || "");
    const assetId = String(created?.assetId || "");
    if (!uploadUrl || !assetId) return { ok: false, error: "nvcf_create_missing_fields" };

    const putRes = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": contentType,
        "x-amz-meta-nvcf-asset-description": description,
      },
      body: buffer,
    });
    if (!putRes.ok) {
      const putRaw = await putRes.text().catch(() => "");
      return { ok: false, error: `nvcf_put_${putRes.status}:${putRaw.slice(0, 120)}` };
    }
    return { ok: true, assetId };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 160) };
  }
}

/**
 * @param {{ NVIDIA_API_KEY?: string, NVIDIA_MODEL?: string }} env
 * @param {Array<{ role: string, content: any }>} messages
 * @param {{ max_tokens?: number, temperature?: number, model?: string, headers?: Record<string, string> }} [opts]
 * @returns {Promise<{ ok: true, text: string, model: string } | { ok: false, error: string }>}
 */
export async function nvidiaChat(env, messages, opts = {}) {
  const key = String(env?.NVIDIA_API_KEY || "").trim();
  if (!key) return { ok: false, error: "NVIDIA_API_KEY unset" };

  const model = String(opts.model || nvidiaModel(env)).trim() || DEFAULT_MODEL;
  const max_tokens = opts.max_tokens ?? 64;
  const temperature = opts.temperature ?? 0;

  try {
    const res = await fetch(`${NVIDIA_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(opts.headers || {}),
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens,
        temperature,
        stream: false,
      }),
    });

    const raw = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        error: `nvidia_http_${res.status}:${raw.slice(0, 180)}`,
      };
    }

    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return { ok: false, error: "nvidia_bad_json" };
    }

    const text = String(data?.choices?.[0]?.message?.content || "").trim();
    if (!text) return { ok: false, error: "nvidia_empty" };
    return { ok: true, text, model };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 160) };
  }
}

/**
 * Multimodal chat: image (data URL) + text prompt via NVIDIA VLM.
 * @param {{ NVIDIA_API_KEY?: string, NVIDIA_VISION_MODEL?: string }} env
 * @param {ArrayBuffer} imageBuffer
 * @param {string} prompt
 * @param {{ max_tokens?: number, temperature?: number, mime?: string }} [opts]
 */
export async function nvidiaVisionChat(env, imageBuffer, prompt, opts = {}) {
  if (!nvidiaConfigured(env)) return { ok: false, error: "NVIDIA_API_KEY unset" };
  if (!imageBuffer || imageBuffer.byteLength === 0) {
    return { ok: false, error: "nvidia_vision_empty_image" };
  }
  if (imageBuffer.byteLength > MAX_VISION_IMAGE_BYTES) {
    return { ok: false, error: "nvidia_vision_image_too_large" };
  }

  const mime = opts.mime || sniffImageMime(imageBuffer);
  const model = nvidiaVisionModel(env);
  const text = String(prompt || "").trim() || "Describe the grocery product.";

  // integrate.api.nvidia.com currently accepts only inline base64 data URLs
  // (NVCF asset_id references return 400). Keep photos under the inline cap;
  // the web client compresses camera shots before upload.
  if (imageBuffer.byteLength > NVCF_INLINE_MAX_BYTES) {
    return { ok: false, error: "nvidia_vision_image_too_large_for_inline" };
  }
  const imageUrl = bufferToDataUrl(imageBuffer, mime);

  return nvidiaChat(
    env,
    [
      {
        role: "user",
        content: [
          { type: "text", text },
          { type: "image_url", image_url: { url: imageUrl } },
        ],
      },
    ],
    {
      model,
      max_tokens: opts.max_tokens ?? 48,
      temperature: opts.temperature ?? 0,
    },
  );
}
