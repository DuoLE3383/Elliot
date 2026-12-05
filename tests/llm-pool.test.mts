// Test cho llm-pool — router fallback miễn phí (0.3.55)
// Chạy: npx -y tsx tests/llm-pool.test.mts
import {
  buildChatBody,
  chatWithPool,
  cooldownFor429,
  llmPoolStatus,
  poolChatMembers,
  poolFlavorForUrl,
  resetLlmPoolForTest,
  type ChatTask,
  type PoolMember,
} from "../src/lib/llm-pool";

let passed = 0;
let failed = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${ok ? "PASS" : "FAIL"} ${name}`);
  if (ok) passed++;
  else {
    failed++;
    console.error(`    expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function checkTrue(name: string, cond: boolean, extra = ""): void {
  console.log(`  ${cond ? "PASS" : "FAIL"} ${name}`);
  if (cond) passed++;
  else {
    failed++;
    if (extra) console.error(`    ${extra}`);
  }
}

// ─── helpers ─────────────────────────────────────────────────────────────────
const ENV_KEYS = [
  "OPENROUTER_API_KEY", "OPENROUTER_MODEL", "LLM_API_KEY",
  "GROQ_API", "GROQ_API_KEY", "GROQ_MODEL",
  "ZAI_API", "ZAI_API_KEY", "ZAI_MODEL",
  "GEMINI_API", "GEMINI_API_KEY", "GEMINI_CHAT_MODEL",
  "CF_ACCOUNT_ID", "CF_API_TOKEN",
  "MODELSCOPE_API_KEY", "MODELSCOPE_MODEL",
];
const savedEnv = new Map<string, string | undefined>();
function setEnv(k: string, v: string | undefined): void {
  if (!savedEnv.has(k)) savedEnv.set(k, process.env[k]);
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}
function restoreEnv(): void {
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  savedEnv.clear();
}

const TASK: ChatTask = {
  system: "sys",
  user: "hello",
  temperature: 0,
  maxTokens: 1200,
};

const mkMember = (over: Partial<PoolMember>): PoolMember => ({
  id: "t",
  chatBase: "https://t.example/v1",
  model: () => "m-1",
  apiKey: () => "k",
  flavor: "plain",
  ...over,
});

// ─── 1. buildChatBody theo flavor ────────────────────────────────────────────
console.log("buildChatBody flavor handling");
const llamaBody = buildChatBody(mkMember({ flavor: "llama", schemaSupport: true }), TASK, false);
check("llama gets chat_template_kwargs", "chat_template_kwargs" in llamaBody, true);
check("llama plain attempt has no response_format", "response_format" in llamaBody, false);
const orBody = buildChatBody(mkMember({ flavor: "openrouter", schemaSupport: true }), TASK, false);
check("openrouter gets reasoning exclude", JSON.stringify((orBody as any).reasoning), JSON.stringify({ effort: "minimal", exclude: true }));
const plainBody = buildChatBody(mkMember({ flavor: "plain" }), TASK, true);
check("plain body clean", Object.keys(plainBody).sort(), ["max_tokens", "messages", "model", "temperature"]);
const schemaBody = buildChatBody(mkMember({ flavor: "plain", schemaSupport: true }), { ...TASK, schema: { type: "object" } }, true);
check("schema attached when supported", "response_format" in schemaBody, true);
const noSchemaBody = buildChatBody(mkMember({ flavor: "plain", schemaSupport: false }), { ...TASK, schema: { type: "object" } }, true);
check("schema dropped when unsupported", "response_format" in noSchemaBody, false);

// ─── 2. cooldownFor429 policy ────────────────────────────────────────────────
console.log("cooldownFor429 policy");
const now = Date.now();
const dayMs = cooldownFor429(429, null, JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-day" } }), 1, now);
const nextMidnight = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1);
checkTrue("openrouter daily cap -> cooldown to next UTC midnight", Math.abs(dayMs - (nextMidnight - now)) < 1500, `dayMs=${dayMs} left=${nextMidnight - now}`);
check("retry-after seconds honored", cooldownFor429(429, "120", "", 1, now), 120000);
check("per-minute body -> 30s", cooldownFor429(429, null, "free-models-per-minute", 1, now), 30000);
check("generic 429 streak1 -> 60s", cooldownFor429(429, null, "quota", 1, now), 60000);
check("generic 429 streak3 -> 240s", cooldownFor429(429, null, "quota", 3, now), 240000);
checkTrue("generic 429 caps at 6h", cooldownFor429(429, null, "quota", 20, now) <= 6 * 3600_000);

// ─── 3. poolChatMembers thứ tự + dedupe ─────────────────────────────────────
console.log("poolChatMembers ordering");
check("loopback llama endpoint uses llama payload", poolFlavorForUrl("http://127.0.0.1:8080/v1"), "llama");
check("all loopback addresses use llama payload", poolFlavorForUrl("http://127.0.0.8:8888"), "llama");
check("LiteLLM loopback proxy uses plain payload", poolFlavorForUrl("http://127.0.0.1:4000/v1", true), "plain");
check("unknown OpenAI-compatible provider uses plain payload", poolFlavorForUrl("https://api.z.ai/api/paas/v4"), "plain");
check("OpenRouter receives OpenRouter-specific payload", poolFlavorForUrl("https://openrouter.ai/api/v1"), "openrouter");
for (const k of ENV_KEYS) setEnv(k, undefined);
setEnv("OPENROUTER_API_KEY", "or-key");
setEnv("GROQ_API", "gq-key");
setEnv("ZAI_API_KEY", "z-key");
setEnv("CF_ACCOUNT_ID", "acct");
setEnv("CF_API_TOKEN", "cf-key");
setEnv("MODELSCOPE_API_KEY", "ms-key");
// GEMINI_CHAT_MODEL not set → gemini-chat member absent even with key
setEnv("GEMINI_API", "g-key");
const members = poolChatMembers(null);
check("member order", members.map((m) => m.id), ["openrouter", "groq", "zai", "cloudflare", "modelscope"]);
check("groq default model", members[1].model(), "qwen/qwen3.8-27b");
check("zai default model", members[2].model(), "glm-4.5-flash");
check("cf model + per-account base", members[3].chatBase, "https://api.cloudflare.com/client/v4/accounts/acct/ai/v1");
setEnv("GEMINI_CHAT_MODEL", "gemini-2.5-flash-lite");
const members2 = poolChatMembers(null);
check("gemini chat joins when model set", members2.map((m) => m.id), ["openrouter", "groq", "zai", "gemini-chat", "cloudflare", "modelscope"]);
// primary = openrouter default URL (no key) → primary dropped, openrouter member kept via key
const members3 = poolChatMembers({ chatBase: "https://openrouter.ai/api/v1", model: "x:free", apiKey: "or-key", flavor: "openrouter" });
check("openrouter primary dedupes member", members3.map((m) => m.id), ["primary", "groq", "zai", "gemini-chat", "cloudflare", "modelscope"]);
checkTrue("primary keeps openrouter headers", members3[0].extraHeaders?.()["X-Title"] === "Elliot");
// primary = llama URL, key riêng — 0.3.56: loopback twin nằm ngay sau primary
const members4 = poolChatMembers({ chatBase: "http://127.0.0.1:8080/v1", model: "local", apiKey: "", flavor: "llama" });
check("llama primary first, twin second, openrouter third", members4.slice(0, 3).map((m) => m.id), ["primary", "primary-twin", "openrouter"]);
check("twin mirrors primary model/flavor", [members4[1].model(), members4[1].flavor], ["local", "llama"]);
check("twin swaps loopback host", members4[1].chatBase, "http://127.0.0.8:8080/v1");

// ─── 3b. LLM_POOL_MODE=litellm (0.6.1): CHỈ LiteLLM primary + loopback twin ──
process.env.LLM_POOL_MODE = "litellm";
const membersLite = poolChatMembers({ chatBase: "http://127.0.0.8:8888/v1", model: "pool-chat", apiKey: "", flavor: "plain" });
check("litellm mode: primary + twin only", membersLite.map((m) => m.id), ["primary", "primary-twin"]);
check("litellm twin swaps to localhost", membersLite[1].chatBase, "http://localhost:8888/v1");
check("litellm twin mirrors model + plain flavor", [membersLite[1].model(), membersLite[1].flavor, membersLite[1].schemaSupport], ["pool-chat", "plain", false]);
delete process.env.LLM_POOL_MODE;

// ─── 4. chatWithPool: 429 → member kế phục vụ, cooldown ghi nhận ────────────
console.log("chatWithPool failover");
resetLlmPoolForTest();
const calls: { url: string; auth: string | undefined; body: any }[] = [];
const realFetch = globalThis.fetch;
// @ts-ignore — mock fetch cho test
globalThis.fetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
  const u = String(url);
  const headers = (init?.headers ?? {}) as Record<string, string>;
  let body: any = {};
  try { body = JSON.parse(String(init?.body ?? "{}")); } catch {}
  calls.push({ url: u, auth: headers.Authorization, body });
  if (u.includes("primary.example")) {
    return new Response(JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-day" } }), { status: 429, headers: { "Content-Type": "application/json" } });
  }
  if (u.includes("api.groq.com")) {
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ verdict: "go", confidence: 0.7, reasons: ["ok"] }) } }] }), { status: 200 });
  }
  return new Response(JSON.stringify({ error: "unexpected " + u }), { status: 500 });
};
const pPrimary = { chatBase: "https://primary.example/v1", model: "big-model", apiKey: "pk", flavor: "plain" as const };
const r1 = await chatWithPool(TASK, { primary: pPrimary, timeoutMs: 5000 });
checkTrue("failover returns ok from groq", r1.ok && r1.member === "groq", `tried=${JSON.stringify(r1.tried)} member=${r1.member}`);
check("groq body has no llama/openrouter fields", Object.keys(calls[calls.length - 1].body).sort(), ["max_tokens", "messages", "model", "temperature"]);
check("groq auth bearer", calls[calls.length - 1].auth, "Bearer gq-key");
// Lần 2: primary đang cooldown (hết quota ngày) → KHÔNG gọi primary nữa
calls.length = 0;
const r2 = await chatWithPool(TASK, { primary: pPrimary, timeoutMs: 5000 });
checkTrue("primary skipped on second call", !calls.some((c) => c.url.includes("primary.example")), JSON.stringify(calls.map((c) => c.url)));
checkTrue("groq serves again", r2.ok && r2.member === "groq");
const status = llmPoolStatus();
const primSt = status.find((s) => s.id === "primary");
checkTrue("primary daily cooldown recorded", (primSt?.cooldownMsLeft ?? 0) > dayMs - 2000, JSON.stringify(primSt));
checkTrue("primary lastError mentions 429 + cooldown", /^429 \(\d+s cooldown\)$/.test(primSt?.lastError ?? ""), primSt?.lastError ?? "");

// Time-sensitive reviews prefer the fast Z.ai flash endpoint.
console.log("fast provider preference");
resetLlmPoolForTest();
calls.length = 0;
// @ts-ignore — mock fetch for fast provider selection
globalThis.fetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
  const u = String(url);
  calls.push({ url: u, auth: undefined, body: JSON.parse(String(init?.body ?? "{}")) });
  return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
};
const fastResult = await chatWithPool(TASK, { primary: pPrimary, timeoutMs: 5000, totalTimeoutMs: 5000, preferFast: true });
checkTrue("fast review prefers Z.ai over slow primary", fastResult.ok && fastResult.member === "zai" && calls[0].url.includes("api.z.ai"));

// ─── 5. hết pool → ok:false + tried đầy đủ ──────────────────────────────────
console.log("pool exhaustion");
resetLlmPoolForTest();
// @ts-ignore — mock fetch cho test
globalThis.fetch = async (url: string | URL): Promise<Response> =>
  new Response(JSON.stringify({ error: { message: "rate limit" } }), { status: 429 });
const r3 = await chatWithPool(TASK, { primary: pPrimary, timeoutMs: 5000 });
check("exhausted result", { ok: r3.ok, status: r3.status, lastKind: r3.lastKind }, { ok: false, status: 429, lastKind: "http" });
// Lần gọi NGAY SAU khi hết pool: toàn bộ member đang cooldown → không một
// fetch nào được phát (không đốt quota nơi đã từ chối), tried ghi đủ đuôi :cooldown
let fetchCount = 0;
// @ts-ignore — mock fetch cho test
globalThis.fetch = async (): Promise<Response> => { fetchCount++; return new Response("{}", { status: 500 }); };
const r4 = await chatWithPool(TASK, { primary: pPrimary, timeoutMs: 5000 });
check("re-exhausted without any fetch", { ok: r4.ok, fetchCount }, { ok: false, fetchCount: 0 });
checkTrue("tried shows all cooldown skips", r4.tried.every((t) => t.endsWith(":cooldown")), JSON.stringify(r4.tried));
// Hết pool do MẠNG (không member nào trả HTTP) → lastKind "network", không status
resetLlmPoolForTest();
// @ts-ignore — mock fetch chết mạng
globalThis.fetch = async (): Promise<Response> => { throw new TypeError("fetch failed"); };
const r5 = await chatWithPool(TASK, { primary: pPrimary, timeoutMs: 5000 });
check("network exhaustion", { ok: r5.ok, status: r5.status, lastKind: r5.lastKind }, { ok: false, status: undefined, lastKind: "network" });

// ─── restore ─────────────────────────────────────────────────────────────────
globalThis.fetch = realFetch;
restoreEnv();

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
