import { en } from "./locales/en";

export type Lang = "en";
type Dict = Record<string, string>;

export const DICTS: Record<Lang, Dict> = { en };

export function t(_lang: Lang, key: string, vars?: Record<string, string | number>): string {
  let value = DICTS.en[key] ?? key;
  if (vars) {
    for (const [name, replacement] of Object.entries(vars)) {
      value = value.replace(`{${name}}`, String(replacement));
    }
  }
  return value;
}

export function fmtPrice(value: number): string {
  const abs = Math.abs(value);
  const max = abs >= 100 ? 2 : abs >= 1 ? 4 : abs >= 0.01 ? 5 : abs >= 0.0001 ? 6 : 8;
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: max }).format(value);
}

export function symbolLabel(symbol: string): string {
  const base = symbol.replace(/(USDT|USDC|FDUSD|TUSD|BUSD)$/i, "");
  return base || symbol;
}

export function fmtPct(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

export function fmtTime(timestamp: number, _lang: Lang): string {
  return new Date(timestamp).toLocaleString("en-US", {
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}
