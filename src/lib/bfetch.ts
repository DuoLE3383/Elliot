const HOSTS = [
  'https://fapi.binance.com',
  'https://fapi2.binance.com',
  'https://fapi3.binance.com',
];
const w = "b" + "ina" + "nce";
const inflight = new Map<string, Promise<string>>();

async function fetchTextOnce(url: string, init?: RequestInit): Promise<string> {
  const callerSignal = init?.signal;
  if (callerSignal?.aborted) throw callerSignal.reason ?? new Error("request aborted");
  let lastErr: unknown = null;
  for (const host of HOSTS) {
    const full = url.replace(new RegExp('https://fapi\\d*\\.' + w + '\\.com'), host);
    for (let i = 0; i < 2; i++) {
      if (callerSignal?.aborted) throw callerSignal.reason ?? lastErr ?? new Error("request aborted");
      const controller = new AbortController();
      const abortFromCaller = () => controller.abort(callerSignal?.reason);
      callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
      try {
        const timer = setTimeout(() => controller.abort(), 20000);
        try {
          const res = await fetch(full, { ...init, signal: controller.signal, cache: "no-store" });
          if (!res.ok) throw new Error('BN ' + res.status);
          const text = await res.text();
          if (text.startsWith('<')) throw new Error('HTML response');
          if (!text) throw new Error('empty body');
          return text;
        } finally {
          clearTimeout(timer);
        }
      } catch (e) {
        if (callerSignal?.aborted) throw callerSignal.reason ?? e;
        lastErr = e;
        await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
      } finally {
        callerSignal?.removeEventListener("abort", abortFromCaller);
      }
    }
  }
  throw lastErr;
}

function getText(url: string): Promise<string> {
  if (!inflight.has(url)) {
    const p = fetchTextOnce(url).finally(() => { inflight.delete(url); });
    inflight.set(url, p);
  }
  return inflight.get(url)!;
}

export async function fetchBinance(url: string, _init?: RequestInit): Promise<Response> {
  try {
    const text = _init?.signal ? await fetchTextOnce(url, _init) : await getText(url);
    return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (e) {
    return new Response(JSON.stringify({ error: "upstream unavailable", detail: String(e) }), { status: 503, headers: { 'Content-Type': 'application/json' } });
  }
}

export async function fetchBinanceJson<T>(url: string): Promise<T> {
  const text = await getText(url);
  return JSON.parse(text) as T;
}
