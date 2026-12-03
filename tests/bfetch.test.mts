import { fetchBinance } from "../src/lib/bfetch";

const originalFetch = globalThis.fetch;
let calls = 0;
let forwardedHeader: string | null = null;
try {
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    forwardedHeader = new Headers(init?.headers).get("x-test-header");
    return new Response("[]", { status: 200 });
  }) as typeof fetch;

  const aborted = new AbortController();
  aborted.abort();
  const abortedResponse = await fetchBinance("https://fapi.binance.com/test?case=aborted", {
    signal: aborted.signal,
  });
  if (abortedResponse.status !== 503 || calls !== 0) {
    throw new Error(`pre-aborted request should not fetch (status=${abortedResponse.status}, calls=${calls})`);
  }

  const inFlightAbort = new AbortController();
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    inFlightAbort.abort();
    if (init?.signal?.aborted) throw new Error("request aborted");
    return new Response("[]", { status: 200 });
  }) as typeof fetch;
  const interruptedResponse = await fetchBinance("https://fapi.binance.com/test?case=in-flight-abort", {
    signal: inFlightAbort.signal,
  });
  if (interruptedResponse.status !== 503 || calls !== 1) {
    throw new Error(`in-flight abort should stop retrying (status=${interruptedResponse.status}, calls=${calls})`);
  }

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    forwardedHeader = new Headers(init?.headers).get("x-test-header");
    return new Response("[]", { status: 200 });
  }) as typeof fetch;
  const response = await fetchBinance("https://fapi.binance.com/test?case=headers", {
    signal: new AbortController().signal,
    headers: { "x-test-header": "forwarded" },
  });
  if (!response.ok || calls !== 2 || forwardedHeader !== "forwarded") {
    throw new Error(`request init was not forwarded (status=${response.status}, calls=${calls})`);
  }

  console.log("3 passed, 0 failed");
} finally {
  globalThis.fetch = originalFetch;
}
