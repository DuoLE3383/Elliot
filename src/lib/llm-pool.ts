// ─── LLM provider pool — fallback miễn phí khi provider chính 429 ────────────
//
// Vấn đề (0.3.55): OpenRouter free cap 20 RPM / 50 RPD (1000 RPD khi tài khoản
// đã từng nạp ≥$10) — và failed attempts VẪN ĐỂM vào quota ngày, Groq free
// ~30 RPM / ~1000 RPD. Engine đốt quota nhanh vì mỗi lượt review/stats-dive có
// thể phát nhiều call (chunked prompt). Trước đây mỗi call-site tự bắt 429 rồi
// gọi Groq (code nhân bản 3 chỗ) và "Decider" pplx chạy TRÊN CÙNG tài khoản
// OpenRouter nên chết theo quota tài khoản — 429 đầy đủ nghĩa là chết cả chuỗi.
//
// Giải pháp: MỘT router duy nhất đi qua POOL provider miễn phí theo thứ tự ưu
// tiên. Member nào 429 (hết quota phút/ngày) / 5xx / timeout / lỗi auth thì bị
// đặt cooldown (429 ngày của OpenRouter → cooldown tới 00:00 UTC) rồi call
// chuyển sang member kế. Hết pool → trả kết quả cuối cho caller giữ nguyên
// hành vi fail-open cũ.
//
// Bảng pool miễn phí đã kiểm chứng 12/2026 (source: docs chính thức từng nhà
// mạng — xem .env.example và commit message):
//   openrouter  nemotron-3-ultra-550b:free  20 RPM / 50 RPD (1000 RPD nếu đã nạp $10)
//   groq        qwen3.8-27b (GROQ_MODEL)    ~30 RPM / ~1k RPD
//   zai         glm-4.5-flash  MIỄN PHÍ     RPM vừa phải, reset theo ngày
//   gemini      gemini-2.5-flash-lite       free tier nhỏ (~20-100 RPD) — member cuối
//   cloudflare  llama-3.1-8b-fp8-fast       10k neurons/ngày ≈ vài trăm call nhỏ
//   modelscope  Qwen3-14B                   2000 call/ngày (500/model/ngày)
//   + 2 decider (chỉ review): gemini-decision-1 (Decisions API, free 200 RPM /
//     10k RPD) và pplx-decider-v1.3:free — trả xác suất noul, KHÔNG phải chat.

export type PoolFlavor = "llama" | "openrouter" | "plain";

/** 1 endpoint trong pool. `chatBase` là phần đứng TRƯỚC "/chat/completions"
 *  (không chơi trò strip /v1 như baseOf — mỗi nhà mạng có đuôi riêng: /v1,
 *  /v4, /openai, /ai/v1). */
export interface PoolMember {
  id: string;
  chatBase: string;
  model: () => string;
  apiKey: () => string;
  /** llama → chat_template_kwargs; openrouter → reasoning{exclude}; plain → sạch */
  flavor: PoolFlavor;
  extraHeaders?: () => Record<string, string>;
  /** member có ăn response_format json_schema không (groq/zai/cf/ms: false) */
  schemaSupport?: boolean;
  /** mô tả ngắn cho status/log */
  label?: string;
}

export interface ChatTask {
  system: string;
  user: string;
  temperature: number;
  maxTokens: number;
  /** json_schema cho retry 400 (chỉ member có schemaSupport) */
  schema?: unknown;
  /** tên json_schema gửi kèm — mặc định verdict, autopsy cần autopsy */
  schemaName?: string;
}

// ─── Cooldown state (module-level — engine serialize call qua withLlmLock) ───

interface MemberState {
  cooldownUntil: number;
  failStreak: number;
  lastError: string;
  served: number;
  lastServedAt: number;
}

const poolState = new Map<string, MemberState>();

const st = (id: string): MemberState => {
  let s = poolState.get(id);
  if (!s) {
    s = { cooldownUntil: 0, failStreak: 0, lastError: "", served: 0, lastServedAt: 0 };
    poolState.set(id, s);
  }
  return s;
};

export const inCooldown = (id: string, now = Date.now()): boolean => st(id).cooldownUntil > now;
export const cooldownLeftMs = (id: string, now = Date.now()): number =>
  Math.max(0, st(id).cooldownUntil - now);

function markFail(id: string, ms: number, err: string, now = Date.now()): void {
  const s = st(id);
  s.cooldownUntil = now + ms;
  s.failStreak += 1;
  s.lastError = err.slice(0, 120);
}

function markOk(id: string, now = Date.now()): void {
  const s = st(id);
  s.cooldownUntil = 0;
  s.failStreak = 0;
  s.lastError = "";
  s.served += 1;
  s.lastServedAt = now;
}

/** reset cho test — không dùng trong production code */
export function resetLlmPoolForTest(): void {
  poolState.clear();
}

// ─── Cooldown policy cho 429 ─────────────────────────────────────────────────
// OpenRouter đếm cả FAILED requests vào cap ngày → không được probe liều:
//   body có "free-models-per-day" → cooldown tới 00:00 UTC kế tiếp (reset daily).
//   body có "free-models-per-minute" → 70s (đủ trôi qua cửa sổ 1 phút).
// Các nhà khác: Retry-After header nếu có, else backoff 60s→2→4×, cap 6h.

const COOLDOWN_MIN_MS = 60_000;
const COOLDOWN_MAX_MS = 6 * 3600_000;

function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
}

export function cooldownFor429(
  status: number,
  retryAfterHeader: string | null,
  bodySnippet: string,
  failStreak: number,
  now = Date.now(),
): number {
  const body = bodySnippet.toLowerCase();
  if (body.includes("free-models-per-day") || body.includes("requests per day")) {
    return Math.max(COOLDOWN_MIN_MS, nextUtcMidnight(now) - now);
  }
  if (retryAfterHeader) {
    const sec = Number(retryAfterHeader.trim());
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(Math.max(sec * 1000, COOLDOWN_MIN_MS), COOLDOWN_MAX_MS);
    }
    const date = Date.parse(retryAfterHeader);
    if (Number.isFinite(date)) {
      return Math.min(Math.max(date - now, COOLDOWN_MIN_MS), COOLDOWN_MAX_MS);
    }
  }
  if (body.includes("per-minute") || body.includes("rate limit")) {
    return 70_000;
  }
  // backoff mũ theo lần chết liên tiếp: 60s, 120s, 240s … cap 6h
  return Math.min(COOLDOWN_MIN_MS * 2 ** Math.max(0, failStreak - 1), COOLDOWN_MAX_MS);
}

// ─── Body builder theo flavor ────────────────────────────────────────────────

export function buildChatBody(m: PoolMember, task: ChatTask, withSchema: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: m.model(),
    messages: [
      { role: "system", content: task.system },
      { role: "user", content: task.user },
    ],
    temperature: task.temperature,
    max_tokens: task.maxTokens,
  };
  if (m.flavor === "llama") body.chat_template_kwargs = { enable_thinking: false };
  if (m.flavor === "openrouter") body.reasoning = { effort: "minimal", exclude: true };
  if (withSchema && m.schemaSupport && task.schema) {
    body.response_format = { type: "json_schema", json_schema: { name: task.schemaName || "verdict", strict: true, schema: task.schema } };
  }
  return body;
}

function memberHeaders(m: PoolMember): Record<string, string> {
  const key = m.apiKey();
  return {
    "Content-Type": "application/json",
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
    ...(m.extraHeaders ? m.extraHeaders() : {}),
  };
}

// ─── Danh sách member miễn phí, theo env ─────────────────────────────────────
// Key nào có trong .env thì member đó mới vào pool — không key, không call.

const env = (...names: string[]): string => {
  for (const n of names) {
    const v = process.env[n]?.trim();
    if (v) return v;
  }
  return "";
};

export const ZAI_URL = "https://api.z.ai/api/paas/v4";
export const GEMINI_OPENAI_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
export const GEMINI_DECIDE_MODEL = "gemini-decision-1";
export const geminiDecideUrl = (): string =>
  env("GEMINI_DECIDE_URL") || `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_DECIDE_MODEL}:decide`;
export const CF_AI_URL = (account: string): string =>
  `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1`;
export const MODELSCOPE_URL = "https://api-inference.modelscope.cn/v1";

export const geminiApiKey = (): string => env("GEMINI_API", "GEMINI_API_KEY", "GOOGLE_API_KEY");
export const geminiChatModel = (): string => env("GEMINI_CHAT_MODEL") || "";
export const zaiApiKey = (): string => env("ZAI_API", "ZAI_API_KEY", "Z_AI_API_KEY");
export const zaiModel = (): string => env("ZAI_MODEL", "ZAI_GLIM_MODEL") || "glm-4.5-flash";
export const cfAccountId = (): string => env("CF_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID");
export const cfApiToken = (): string => env("CF_API_TOKEN", "CLOUDFLARE_API_TOKEN");
export const cfModel = (): string => env("CF_MODEL", "CLOUDFLARE_MODEL") || "@cf/meta/llama-3.1-8b-instruct-fp8-fast";
export const modelscopeApiKey = (): string => env("MODELSCOPE_API_KEY", "MODELSCOPE_TOKEN");
export const modelscopeModel = (): string => env("MODELSCOPE_MODEL") || "Qwen/Qwen3-14B";

const openRouterMember = (): PoolMember | null => {
  const key = env("OPENROUTER_API_KEY", "LLM_API_KEY");
  if (!key) return null;
  return {
    id: "openrouter",
    chatBase: "https://openrouter.ai/api/v1",
    model: () => env("OPENROUTER_MODEL") || "nvidia/nemotron-3-ultra-550b-a55b:free",
    apiKey: () => key,
    flavor: "openrouter",
    schemaSupport: true,
    extraHeaders: () => ({ "HTTP-Referer": "https://elliot.local", "X-Title": "Elliot" }),
    label: "OpenRouter free (20 RPM / 50 RPD)",
  };
};

const groqMember = (): PoolMember | null => {
  const key = env("GROQ_API", "GROQ_API_KEY");
  if (!key) return null;
  return {
    id: "groq",
    chatBase: "https://api.groq.com/openai/v1",
    model: () => env("GROQ_MODEL") || "qwen/qwen3.8-27b",
    apiKey: () => key,
    flavor: "plain",
    schemaSupport: false,
    label: "Groq free (~30 RPM / ~1k RPD)",
  };
};

const zaiMember = (): PoolMember | null => {
  const key = zaiApiKey();
  if (!key) return null;
  return {
    id: "zai",
    chatBase: ZAI_URL,
    model: () => zaiModel(),
    apiKey: () => key,
    flavor: "plain",
    schemaSupport: false,
    label: "Z.ai GLM-4.5-Flash (free)",
  };
};

const geminiChatMember = (): PoolMember | null => {
  const key = geminiApiKey();
  const model = geminiChatModel();
  if (!key || !model) return null;
  return {
    id: "gemini-chat",
    chatBase: GEMINI_OPENAI_URL,
    model: () => model,
    apiKey: () => key,
    flavor: "plain",
    schemaSupport: false,
    label: "Gemini OpenAI-compat free tier",
  };
};

const cfMember = (): PoolMember | null => {
  const account = cfAccountId();
  const key = cfApiToken();
  if (!account || !key) return null;
  return {
    id: "cloudflare",
    chatBase: CF_AI_URL(account),
    model: () => cfModel(),
    apiKey: () => key,
    flavor: "plain",
    schemaSupport: false,
    label: "Cloudflare Workers AI (10k neurons/day)",
  };
};

const modelscopeMember = (): PoolMember | null => {
  const key = modelscopeApiKey();
  if (!key) return null;
  return {
    id: "modelscope",
    chatBase: MODELSCOPE_URL,
    model: () => modelscopeModel(),
    apiKey: () => key,
    flavor: "plain",
    schemaSupport: false,
    label: "ModelScope free (2000 calls/day)",
  };
};

/** Member đầu tiên = endpoint PRIMARY của caller (env LLM_URL / panel / default
 *  OpenRouter) — giữ nguyên ưu tiên cấu hình người dùng; các member sau chỉ
 *  kích hoạt khi có key. Trả về mảng kèm cờ isPrimary cho member đầu. */
export interface PoolCandidate extends PoolMember {
  isPrimary?: boolean;
}

export function poolChatMembers(primary: { chatBase: string; model: string; apiKey: string; flavor: PoolFlavor } | null): PoolCandidate[] {
  const list: PoolCandidate[] = [];
  if (primary && primary.chatBase) {
    list.push({
      id: "primary",
      chatBase: primary.chatBase,
      model: () => primary.model,
      apiKey: () => primary.apiKey,
      flavor: primary.flavor,
      schemaSupport: primary.flavor === "plain" ? false : true,
      label: "primary endpoint (LLM_URL/panel)",
      isPrimary: true,
      // primary openrouter sẽ trùng member "openrouter" bên dưới → dedupe ở caller
      ...(primary.flavor === "openrouter" ? { extraHeaders: () => ({ "HTTP-Referer": "https://elliot.local", "X-Title": "Elliot" }) } : {}),
    });
    if (primary.flavor === "openrouter" && !primary.apiKey) {
      // primary chính là OpenRouter default nhưng KHÔNG có key → bỏ, khỏi mất
      // thời gian chờ 401; pool member openrouter cũng không vào (không key).
      list.pop();
    }
  }
  const or = openRouterMember();
  // dedupe: primary là openrouter (cùng base) thì member openrouter là chính nó
  if (or && !list.some((m) => m.chatBase.includes("openrouter.ai"))) list.push(or);
  const gm = [groqMember(), zaiMember(), geminiChatMember(), cfMember(), modelscopeMember()];
  for (const m of gm) if (m) list.push(m);
  return list;
}

// ─── Router chính ────────────────────────────────────────────────────────────

export interface PoolResult {
  /** true = có Response 200 (member đã ghi nhận served) */
  ok: boolean;
  /** Response 200 của member thắng cuộc */
  res?: Response;
  /** member đã phục vụ call này */
  member?: string;
  /** id các member đã thử (theo thứ tự) — cho log/debug */
  tried: string[];
  /** khi ok=false: HTTP status của member cuối cùng (undefined = chết mạng/timeout) */
  status?: number;
  /** khi ok=false: body snippet ≤240 ký tự của member cuối (nhận diện 429 ngày) */
  bodySnippet?: string;
  /** khi ok=false: lỗi cuối cùng thuộc loại nào — caller dùng để map detail
   *  giữ semantics cũ (timeout → "timeout", network → "error", http → "http-N") */
  lastKind?: "timeout" | "network" | "http";
  /** khi ok=false: lý do tổng hợp */
  detail?: string;
}

const SNIPPET_MAX = 240;

export async function chatWithPool(
  task: ChatTask,
  opts: {
    primary?: { chatBase: string; model: string; apiKey: string; flavor: PoolFlavor } | null;
    timeoutMs?: number;
    /** retry schema trên member hiện tại khi nhận 400 (chỉ member hỗ trợ) */
    schemaRetry?: boolean;
    /** autopsy: thử có schema trước, 400 thì thử lại không schema */
    schemaFirst?: boolean;
  } = {},
): Promise<PoolResult> {
  const members = poolChatMembers(opts.primary ?? null);
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const tried: string[] = [];
  let lastStatus: number | undefined;
  let lastBody = "";
  let lastMember = "";
  let lastKind: "timeout" | "network" | "http" | undefined;

  for (const m of members) {
    if (inCooldown(m.id)) {
      tried.push(`${m.id}:cooldown`);
      continue;
    }
    tried.push(m.id);
    const attempt = async (withSchema: boolean): Promise<Response> => {
      return fetch(`${m.chatBase}/chat/completions`, {
        method: "POST",
        headers: memberHeaders(m),
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify(buildChatBody(m, task, withSchema)),
      });
    };
    try {
      const firstWithSchema = !!opts.schemaFirst && !!task.schema && !!m.schemaSupport;
      let res = await attempt(firstWithSchema);
      // 400 → thử đúng một lần với json_schema (cứu model trả JSON chặt), như
      // nhánh llama cũ; member không hỗ trợ schema thì bỏ qua luôn.
      if (res.status === 400 && opts.schemaRetry && m.schemaSupport && task.schema) {
        res = await attempt(!firstWithSchema);
      }
      if (res.ok) {
        markOk(m.id);
        if (m.id !== "primary") console.log(`[llm-pool] served by ${m.id} (${m.model()})`);
        return { ok: true, res, member: m.id, tried };
      }
      lastStatus = res.status;
      lastMember = m.id;
      lastBody = (await res.text().catch(() => "")).slice(0, SNIPPET_MAX);
      lastKind = "http";
      if (res.status === 429) {
        const s = st(m.id);
        const ms = cooldownFor429(res.status, res.headers.get("retry-after"), lastBody, s.failStreak + 1);
        markFail(m.id, ms, `429 (${Math.round(ms / 1000)}s cooldown)`);
        console.log(`[llm-pool] ${m.id} 429 -> cooldown ${Math.round(ms / 1000)}s`);
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        markFail(m.id, COOLDOWN_MAX_MS, `http-${res.status} auth`);
        console.log(`[llm-pool] ${m.id} ${res.status} auth -> cooldown 6h`);
        continue;
      }
      if (res.status === 404) {
        markFail(m.id, 3600_000, "http-404 model");
        console.log(`[llm-pool] ${m.id} 404 model -> cooldown 1h`);
        continue;
      }
      if (res.status >= 500) {
        markFail(m.id, 45_000, `http-${res.status} server`);
        console.log(`[llm-pool] ${m.id} ${res.status} -> cooldown 45s`);
        continue;
      }
      // 400/422/…: member này không ăn payload — cooldown dài, chuyển member
      markFail(m.id, 1800_000, `http-${res.status}`);
      console.log(`[llm-pool] ${m.id} ${res.status} -> cooldown 30m`);
      continue;
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      lastStatus = undefined;
      lastBody = "";
      lastMember = m.id;
      lastKind = timedOut ? "timeout" : "network";
      markFail(m.id, 45_000, timedOut ? "timeout" : "network");
      console.log(`[llm-pool] ${m.id} ${timedOut ? "timeout" : "network"} -> cooldown 45s`);
      continue;
    }
  }
  if (!lastKind) {
    // Toàn pool đang cooldown — lượt này không member nào được thử: suy kind
    // từ lastError đã ghi của member đầu tiên để caller map detail đúng
    // semantics cũ (dead llama → "error", llama chậm → "timeout", 429 → "http").
    for (const t of tried) {
      const s = poolState.get(t.replace(":cooldown", ""));
      if (!s?.lastError) continue;
      if (s.lastError.startsWith("timeout")) { lastKind = "timeout"; break; }
      if (s.lastError.startsWith("network")) { lastKind = "network"; break; }
      lastKind = "http";
      break;
    }
  }
  return {
    ok: false,
    tried,
    ...(lastStatus !== undefined ? { status: lastStatus } : {}),
    ...(lastBody ? { bodySnippet: lastBody } : {}),
    ...(lastKind ? { lastKind } : {}),
    detail: `pool exhausted${lastMember ? ` (last: ${lastMember})` : ""}${lastStatus !== undefined ? ` http-${lastStatus}` : ""}`,
  };
}

// ─── Status cho route debug / log ────────────────────────────────────────────

export function llmPoolStatus(now = Date.now()): { id: string; cooldownMsLeft: number; failStreak: number; lastError: string; served: number }[] {
  return [...poolState.entries()].map(([id, s]) => ({
    id,
    cooldownMsLeft: Math.max(0, s.cooldownUntil - now),
    failStreak: s.failStreak,
    lastError: s.lastError,
    served: s.served,
  }));
}
