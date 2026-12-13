const DEFAULT_EXCHANGE_RATE_URL = "https://api.frankfurter.dev/v1/latest?base=USD&symbols=CNY,EUR,GBP,JPY";
const FALLBACK_EXCHANGE_RATE_URL = "https://allratestoday.com/api/compat/frankfurter/latest?base=USD&symbols=CNY,EUR,GBP,JPY";
const CACHE_TTL_MS = 15 * 60 * 1000;

export interface ExchangeRateItem {
  pair: "USD/CNY" | "EUR/USD" | "GBP/USD" | "USD/JPY";
  value: number;
  decimals: number;
}

type ExchangeRateSourceLabel = "Frankfurter / ECB reference rates" | "AllRatesToday / ECB reference rates";

export interface TodayExchangeRates {
  date: string;
  base: "USD";
  rates: ExchangeRateItem[];
  source: ExchangeRateSourceLabel;
  fetchedAt: string;
}

interface FrankfurterPayload {
  base?: unknown;
  date?: unknown;
  rates?: Record<string, unknown>;
}

let cachedRates: TodayExchangeRates | null = null;
let cachedAt = 0;

// 自定义地址只请求该地址；默认源失败时才请求备用源。
function rateSources(): Array<{ url: string; label: ExchangeRateSourceLabel }> {
  const configured = process.env.GOODJOB_EXCHANGE_RATES_URL?.trim();
  if (configured) return [{ url: configured, label: "Frankfurter / ECB reference rates" }];
  return [
    { url: DEFAULT_EXCHANGE_RATE_URL, label: "Frankfurter / ECB reference rates" },
    { url: FALLBACK_EXCHANGE_RATE_URL, label: "AllRatesToday / ECB reference rates" }
  ];
}

function finiteRate(payload: FrankfurterPayload, currency: string) {
  const value = Number(payload.rates?.[currency]);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`汇率数据缺少有效的 ${currency} 报价`);
  }
  return value;
}

function parsePayload(value: unknown, source: ExchangeRateSourceLabel): Omit<TodayExchangeRates, "fetchedAt"> {
  const payload = value as FrankfurterPayload;
  if (payload.base !== "USD" || typeof payload.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(payload.date)) {
    throw new Error("汇率数据格式不正确");
  }
  const eur = finiteRate(payload, "EUR");
  const gbp = finiteRate(payload, "GBP");
  return {
    date: payload.date,
    base: "USD",
    rates: [
      { pair: "USD/CNY", value: finiteRate(payload, "CNY"), decimals: 4 },
      { pair: "EUR/USD", value: 1 / eur, decimals: 4 },
      { pair: "GBP/USD", value: 1 / gbp, decimals: 4 },
      { pair: "USD/JPY", value: finiteRate(payload, "JPY"), decimals: 2 }
    ],
    source
  };
}

async function fetchRates(url: string, label: ExchangeRateSourceLabel) {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(8_000)
  });
  if (!response.ok) throw new Error(`汇率源返回 HTTP ${response.status}`);
  return parsePayload(await response.json(), label);
}

export async function getTodayExchangeRates(force = false): Promise<TodayExchangeRates> {
  if (!force && cachedRates && Date.now() - cachedAt < CACHE_TTL_MS) return cachedRates;
  let lastError: unknown;
  for (const { url, label } of rateSources()) {
    try {
      const parsed = await fetchRates(url, label);
      cachedRates = { ...parsed, fetchedAt: new Date().toISOString() };
      cachedAt = Date.now();
      return cachedRates;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
