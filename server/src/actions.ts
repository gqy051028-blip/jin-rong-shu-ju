// 金融数据: market watch board + data calendar.
// Quotes come from ctx.tool.finance_ticker (structured fields only).
// ETF flows / fear&greed / treasury holdings / earnings / econ releases /
// NYSE holidays come from ctx.tool.web_search snippets distilled by
// ctx.inference.complete into a strict schema, keeping source URLs verbatim.
// Everything is cached in ctx.db; refresh helpers keep stored rows on failure.

import {
defineAction,
refreshData,
refreshEach,
refreshStatus,
refreshStatusSchema,
z,
type ActionsModule,
type Ctx,
} from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

export const CRYPTO = ["BTC", "ETH"] as const;
export const WATCHLIST = [
  "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA",
  "ANT", "MU", "SNDK", "SPCX", "QQQ", "MSTR",
] as const;
export const TREASURY = ["MSTR", "ASST", "XXI", "3350.T", "MARA"] as const;
const ALL_SYMBOLS: string[] = [...new Set<string>([...CRYPTO, ...WATCHLIST, ...TREASURY])];

const QUOTES_KEY = "quotes";
const INTEL_KEY = "intel";

// Refresh throttling: minimum interval between real fetches per half, so
// repeated manual clicks don't burn search/inference quota. Concurrent
// calls for the same half merge onto one in-flight run.
// NOTE: inFlight is per-process memory only. This artifact runs as a single
// instance, so that is sufficient; if it ever scales horizontally, the
// merge lock would need to move to the DB (TTL lease) or shared KV —
// until then, worst case across processes is a duplicate refresh, which
// the per-section merge below makes harmless to stored data.
const QUOTES_MIN_INTERVAL_MS = 60_000;
const INTEL_MIN_INTERVAL_MS = 30 * 60_000;
const inFlight: { quotes: Promise<unknown> | null; intel: Promise<unknown> | null } = {
  quotes: null,
  intel: null,
};
function runOnce<T>(half: "quotes" | "intel", run: () => Promise<T>): Promise<T> {
  const existing = inFlight[half] as Promise<T> | null;
  if (existing) return existing;
  const p = run().finally(() => {
    if (inFlight[half] === p) inFlight[half] = null;
  });
  inFlight[half] = p;
  return p;
}

// ---- Intel schema (shared by inference extraction and the API response) ----

const sourceFields = {
  source_title: z.string().nullable(),
  source_url: z.string().nullable(),
};

const INTEL_SECTIONS = [
  "etf", "fear_greed", "treasury", "earnings", "econ", "fed", "risks", "holidays",
] as const;

export const intelSchema = z.object({
  partial_failed: z.array(z.string()).default([]).describe("Search groups that failed in the last refresh; set by the server, extraction leaves empty"),
  section_updated_at: z.record(z.string(), z.string()).default({}).describe("Per-section last-fresh-data ISO timestamps; set by the server on save, extraction leaves empty"),
  section_state: z.record(z.string(), z.string()).default({}).describe("Per-section state from last save: fresh/cleared/failed/stale/expired; set by the server, extraction leaves empty"),
  cleared: z.array(z.enum(INTEL_SECTIONS)).default([]).describe("Sections the snippets EXPLICITLY state are withdrawn/no longer applicable (e.g. a fund discontinued); empty in almost all cases — missing data is NOT cleared"),
  etf: z
    .object({
      date: z.string().nullable().describe("Trading date the flow figure is for, YYYY-MM-DD"),
      net_flow_usd_m: z.number().nullable().describe("Total US spot BTC ETF net flow in USD millions; negative = net outflow"),
      ibit_usd_m: z.number().nullable().describe("IBIT net flow in USD millions, signed"),
      fbtc_usd_m: z.number().nullable().describe("FBTC net flow in USD millions, signed"),
      note_cn: z.string().nullable().describe("One short factual sentence in Simplified Chinese, e.g. streak context. No advice."),
      history: z.array(z.object({
        date: z.string().describe("Trading date YYYY-MM-DD"),
        net_flow_usd_m: z.number().describe("That day's total net flow in USD millions, signed"),
      })).default([]).describe("Daily net flows for recent trading days when stated, oldest first; empty if not stated"),
      ...sourceFields,
    })
    .nullable(),
  fear_greed: z
    .object({
      value: z.number().nullable().describe("0-100 index value"),
      label: z.string().nullable().describe("Label as reported, e.g. Extreme Fear"),
      updated: z.string().nullable().describe("When the reading was updated, as reported (date or datetime)"),
      ...sourceFields,
    })
    .nullable(),
  treasury: z.array(
    z.object({
      symbol: z.string().describe("Ticker, one of MSTR ASST XXI 3350.T MARA"),
      btc_holdings: z.number().nullable().describe("Total BTC held, in BTC, exact disclosed figure — never rounded to the nearest thousand; if the snippet states an exact holdings count, use it verbatim"),
      avg_cost_usd: z.number().nullable().describe("Average purchase cost per BTC in USD if disclosed"),
      latest_action_cn: z.string().nullable().describe("Latest disclosed buy/sell fact in Simplified Chinese with quantity and date if stated. Facts only, no advice, no signal interpretation beyond what was disclosed."),
      action_date: z.string().nullable().describe("Date of latest action/disclosure, YYYY-MM-DD if known"),
      ...sourceFields,
    }),
  ),
  earnings: z.array(
    z.object({
      symbol: z.string(),
      date: z.string().describe("Earnings date YYYY-MM-DD (US Eastern date)"),
      timing_cn: z.string().nullable().describe("盘前 / 盘后 / 待定 if stated, else null"),
      confirmed: z.boolean().nullable().describe("true if company-confirmed, false if estimated/TBA, null if unclear"),
      ...sourceFields,
    }),
  ),
  econ: z.array(
    z.object({
      name_cn: z.string().describe("Release name in Simplified Chinese, e.g. 美国PCE物价指数"),
      datetime_et: z.string().describe("Release datetime in US Eastern, format YYYY-MM-DD HH:mm (24h)"),
      importance: z.enum(["高", "中", "低"]).nullable(),
      ...sourceFields,
    }),
  ),
  fed: z
    .object({
      target_range: z.string().nullable().describe("Current federal funds target range as reported, e.g. 3.50%-3.75%"),
      last_change_cn: z.string().nullable().describe("Last rate change fact in Simplified Chinese with date and size, e.g. 2026年12月9日降息25个基点"),
      next_fomc_cn: z.string().nullable().describe("Next FOMC meeting dates in Simplified Chinese, e.g. 2027年1月27-28日"),
      expectations: z.array(z.object({
        label_cn: z.string().describe("Outcome label in Simplified Chinese, e.g. 加息25个基点 / 维持不变 / 降息25个基点"),
        prob: z.number().describe("Market-implied probability percent 0-100 as stated"),
      })).default([]).describe("Market-implied probabilities for the next FOMC meeting when stated; empty otherwise"),
      expectations_cn: z.string().nullable().describe("Market-implied rate expectations for the next meeting (e.g. CME FedWatch probabilities) as a factual sentence in Simplified Chinese, including the as-of date if stated. Never present as a prediction of our own."),
      balance_sheet_cn: z.string().nullable().describe("Fed balance sheet / QT-QE status fact in Simplified Chinese with size and date if stated"),
      officials: z.array(
        z.object({
          name: z.string().describe("Official name, e.g. Kevin Warsh （凯文·沃什）"),
          statement_cn: z.string().describe("Recent market-relevant statement summarized factually in Simplified Chinese"),
          date: z.string().nullable().describe("Statement date YYYY-MM-DD if known"),
          ...sourceFields,
        }),
      ),
      ...sourceFields,
    })
    .nullable()
    .default(null),
  risks: z.array(
    z.object({
      id: z.enum(["tightening", "dollar_yen", "oil", "ai_debt"]),
      title_cn: z.string().describe("Short risk title in Simplified Chinese"),
      level: z.enum(["高", "中"]).describe("Risk level based on stated severity"),
      fact_cn: z.string().describe("Confirmed facts only, with figures and dates as stated in snippets, Simplified Chinese"),
      impact_cn: z.string().describe("Why it matters for BTC/ETH and US tech watchlist; mark any inference with 推测： prefix"),
      next_cn: z.string().describe("Next validation point or date to watch, Simplified Chinese"),
      ...sourceFields,
    }),
  ).default([]),
  holidays: z.array(
    z.object({
      date: z.string().describe("US Eastern date YYYY-MM-DD"),
      type: z.enum(["closed", "early_close"]),
      name_cn: z.string().describe("Holiday name in Simplified Chinese"),
      close_time_et: z.string().nullable().describe("Early close time ET HH:mm, e.g. 13:00; null for full closure"),
      ...sourceFields,
    }),
  ),
});

export type Intel = z.infer<typeof intelSchema>;

// Source URLs come from search snippets via inference; only http(s) links
// may be stored or served, anything else (javascript:, data:, …) is nulled.
function safeUrl(url: string | null | undefined): string | null {
  return url && /^https?:\/\//i.test(url) ? url : null;
}
function sanitizeIntelUrls<T>(value: T): T {
  if (Array.isArray(value)) return value.map(sanitizeIntelUrls) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] =
        k === "source_url" && typeof v === "string"
          ? safeUrl(v)
          : sanitizeIntelUrls(v);
    }
    return out as T;
  }
  return value;
}

// Calendar sections only ever describe upcoming events, so past entries are
// pruned instead of lingering in storage: earnings keep a 2-day grace
// (just-reported), econ/holidays keep today (US Eastern) onward. Entries
// with unparseable dates are dropped — they can't be shown as upcoming.
function etTodayStr(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}
function shiftDateStr(dateStr: string, days: number): string {
  const [y = 1970, m = 1, d = 1] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function pruneEarnings<T extends { date: string }>(rows: T[]): T[] {
  const cutoff = shiftDateStr(etTodayStr(), -2);
  return rows.filter((r) => DATE_RE.test(r.date) && r.date >= cutoff);
}
function pruneEcon<T extends { datetime_et: string }>(rows: T[]): T[] {
  const today = etTodayStr();
  return rows.filter((r) => {
    const date = r.datetime_et.slice(0, 10);
    return DATE_RE.test(date) && date >= today;
  });
}
function pruneHolidays<T extends { date: string }>(rows: T[]): T[] {
  const today = etTodayStr();
  return rows.filter((r) => DATE_RE.test(r.date) && r.date >= today);
}

// Treasury cards show btc_holdings as the headline and latest_action_cn as
// the body, so the two must agree. Extraction sometimes takes a rounded
// headline figure (44,000) while the exact disclosed count (44,055) sits in
// the action text; when the headline is a round thousand and the text states
// a nearby exact holdings count, the exact count wins. Buy quantities
// (买入500枚) never match: only 持仓/持有/增至 phrasing counts as holdings.
function reconcileTreasuryHoldings<T extends { btc_holdings: number | null; latest_action_cn: string | null }>(t: T): T {
  const held = t.btc_holdings;
  if (held == null || held <= 0 || held % 1000 !== 0 || !t.latest_action_cn) return t;
  const m = t.latest_action_cn.match(/(?:持仓|持有|增至)\s*(?:为|达|约)?\s*([\d,]+)\s*枚/);
  if (!m?.[1]) return t;
  const exact = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(exact) || exact < 1000 || exact === held) return t;
  if (Math.abs(exact - held) / held > 0.02) return t;
  return { ...t, btc_holdings: exact };
}

const quoteSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  price: z.number().nullable(),
  change: z.number().nullable(),
  changePercent: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  currency: z.string().nullable(),
  marketStatus: z.string().nullable(),
  asOf: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  sourceLabel: z.string().nullable(),
  history: z.array(z.object({ date: z.string(), close: z.number() })),
  updatedAt: z.string(),
});

const dashboardResponse = z.object({
  quotes: z.array(quoteSchema),
  intel: intelSchema.nullable(),
  intelUpdatedAt: z.string().nullable(),
  quotesStatus: refreshStatusSchema,
  intelStatus: refreshStatusSchema,
  serverNow: z.string(),
});

export const Actions = {
  getDashboard: defineAction({
    description:
      "Returns cached quotes (BTC/ETH, US watchlist, BTC treasury companies), the cached intel snapshot (ETF flows, fear & greed, treasury holdings, earnings, economic releases, NYSE holidays), and refresh status.",
    request: z.object({}),
    response: dashboardResponse,
    async handler(ctx): Promise<z.infer<typeof dashboardResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.quotes);
      const bySymbol = new Map(rows.map((r) => [r.symbol, r]));
      const quotes = ALL_SYMBOLS.flatMap((symbol) => {
        const r = bySymbol.get(symbol);
        if (!r) return [];
        let history: { date: string; close: number }[] = [];
        if (r.historyJson) {
          try {
            const parsed: unknown = JSON.parse(r.historyJson);
            if (Array.isArray(parsed)) {
              history = parsed.filter(
                (p): p is { date: string; close: number } =>
                  typeof p === "object" && p !== null &&
                  typeof (p as { date?: unknown }).date === "string" &&
                  typeof (p as { close?: unknown }).close === "number",
              );
            }
          } catch {
            history = [];
          }
        }
        return [{
          symbol: r.symbol,
          name: r.name,
          price: r.price,
          change: r.change,
          changePercent: r.changePercent,
          high: r.high,
          low: r.low,
          currency: r.currency,
          marketStatus: r.marketStatus,
          asOf: r.asOf,
          sourceUrl: safeUrl(r.sourceUrl),
          sourceLabel: r.sourceLabel,
          history,
          updatedAt: r.updatedAt.toISOString(),
        }];
      });
      const intelRows = await db.select().from(schema.intel).where(eq(schema.intel.id, 1));
      const intelRow = intelRows[0];
      let intel: Intel | null = null;
      if (intelRow) {
        try {
          const parsed = intelSchema.safeParse(JSON.parse(intelRow.payloadJson));
          if (parsed.success) {
            const clean = sanitizeIntelUrls(parsed.data);
            intel = {
              ...clean,
              // Same headline/body alignment as save-time, so rows stored
              // before the rule display consistently right away; the
              // stored row itself is corrected on the next refresh save.
              treasury: clean.treasury.map(reconcileTreasuryHoldings),
              earnings: pruneEarnings(clean.earnings),
              econ: pruneEcon(clean.econ),
              holidays: pruneHolidays(clean.holidays),
            };
          }
        } catch {
          intel = null;
        }
      }
      return {
        quotes,
        intel,
        intelUpdatedAt: intelRow ? intelRow.updatedAt.toISOString() : null,
        quotesStatus: await refreshStatus(ctx, QUOTES_KEY),
        intelStatus: await refreshStatus(ctx, INTEL_KEY),
        serverNow: new Date().toISOString(),
      };
    },
  }),

  refreshDashboard: defineAction({
    description:
      "Refreshes market data: scope=all refreshes quotes and intel (ETF flows, fear & greed, treasury holdings, earnings/economic/holiday calendar); scope=quotes or scope=intel refreshes only that half. Throttled (quotes 60s, intel 30min) and concurrent calls merge; failed fetches keep stored data.",
    request: z.object({
      scope: z.enum(["all", "quotes", "intel"]).default("all"),
    }),
    response: z.object({
      quotesStatus: refreshStatusSchema,
      intelStatus: refreshStatusSchema,
      throttled: z.object({ quotes: z.boolean(), intel: z.boolean() }),
    }),
    async handler(ctx, args) {
      let quotesStatus = await refreshStatus(ctx, QUOTES_KEY);
      let intelStatus = await refreshStatus(ctx, INTEL_KEY);
      const throttled = { quotes: false, intel: false };
      // Cooldown counts from the last attempt (success or failure), so a
      // failing refresh can't be re-fired immediately either.
      const inCooldown = (
        status: { attemptedAt: string | null; running: boolean },
        intervalMs: number,
        half: "quotes" | "intel",
      ) => {
        if (inFlight[half]) return false; // merge onto the running call
        if (status.running) return true;
        const attempted = status.attemptedAt ? Date.parse(status.attemptedAt) : 0;
        return attempted > 0 && Date.now() - attempted < intervalMs;
      };
      if (args.scope === "all" || args.scope === "quotes") {
        if (inCooldown(quotesStatus, QUOTES_MIN_INTERVAL_MS, "quotes")) {
          throttled.quotes = true;
        } else {
          quotesStatus = await runOnce("quotes", () => refreshQuotes(ctx))
            .catch(() => refreshStatus(ctx, QUOTES_KEY));
        }
      }
      if (args.scope === "all" || args.scope === "intel") {
        if (inCooldown(intelStatus, INTEL_MIN_INTERVAL_MS, "intel")) {
          throttled.intel = true;
        } else {
          intelStatus = await runOnce("intel", () => refreshIntel(ctx))
            .catch(() => refreshStatus(ctx, INTEL_KEY));
        }
      }
      // Only invalidate when at least one half actually refreshed; a fully
      // throttled call changed nothing, so don't make clients refetch.
      const ranQuotes = (args.scope === "all" || args.scope === "quotes") && !throttled.quotes;
      const ranIntel = (args.scope === "all" || args.scope === "intel") && !throttled.intel;
      if (ranQuotes || ranIntel) ctx.invalidateQueries();
      return { quotesStatus, intelStatus, throttled };
    },
  }),
} satisfies ActionsModule;

// ---- Quotes ----

// BTC/ETH from Binance spot public mirror (data-api.binance.vision);
// user accepted spot prices (perpetual endpoint is geo-restricted).
async function fetchBinanceQuote(symbol: "BTC" | "ETH") {
  const pair = `${symbol}USDT`;
  const attempts = [
    { label: "币安现货", base: "https://data-api.binance.vision/api/v3" },
  ];
  for (const a of attempts) {
    try {
      const [tickerRes, klinesRes] = await Promise.all([
        fetch(`${a.base}/ticker/24hr?symbol=${pair}`, { signal: AbortSignal.timeout(8000) }),
        fetch(`${a.base}/klines?symbol=${pair}&interval=1d&limit=30`, { signal: AbortSignal.timeout(8000) }),
      ]);
      if (!tickerRes.ok) continue;
      const t = (await tickerRes.json()) as Record<string, unknown>;
      const num = (v: unknown) => {
        const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
        return Number.isFinite(n) ? n : null;
      };
      const price = num(t.lastPrice);
      if (price == null) continue;
      let history: { date: string; close: number }[] = [];
      if (klinesRes.ok) {
        const klines = (await klinesRes.json()) as unknown;
        if (Array.isArray(klines)) {
          history = klines.flatMap((k) => {
            if (!Array.isArray(k)) return [];
            const openTime = num(k[0]);
            const close = num(k[4]);
            if (openTime == null || close == null) return [];
            const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date(openTime));
            return [{ date, close }];
          });
        }
      }
      return {
        symbol,
        name: symbol === "BTC" ? "Bitcoin" : "Ethereum",
        price,
        change: num(t.priceChange),
        changePercent: num(t.priceChangePercent),
        high: num(t.highPrice),
        low: num(t.lowPrice),
        currency: "USDT",
        marketStatus: null,
        asOf: new Date().toISOString(),
        sourceUrl: null,
        sourceLabel: a.label,
        historyJson: history.length ? JSON.stringify(history) : null,
      };
    } catch {
      continue;
    }
  }
  return null;
}

// Tool results arrive as untyped JSON; narrow them with zod instead of
// trusting the shape, so a malformed payload fails the item (keeping the
// stored row) rather than crashing or writing garbage.
const financeTickerContent = z.object({
  instrument: z.object({
    name: z.string().nullable().optional(),
    price: z.number().nullable().optional(),
    change: z.number().nullable().optional(),
    change_percent: z.number().nullable().optional(),
    high: z.number().nullable().optional(),
    low: z.number().nullable().optional(),
    currency: z.string().nullable().optional(),
    market_status: z.string().nullable().optional(),
    as_of: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
    history: z.object({
      points: z.array(z.object({
        date: z.string().nullable().optional(),
        close: z.number().nullable().optional(),
      })).optional(),
    }).nullable().optional(),
  }).nullable().optional(),
  sources: z.array(z.object({
    url: z.string().nullable().optional(),
  })).optional(),
});
const webSearchContent = z.object({
  results: z.array(z.object({
    title: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
    source: z.string().nullable().optional(),
    snippet: z.string().nullable().optional(),
  })).optional(),
});

function refreshQuotes(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  return refreshEach(ctx, QUOTES_KEY, {
    items: ALL_SYMBOLS,
    label: "行情",
    timeoutMs: 120_000,
    fetch: async (symbol) => {
      if (symbol === "BTC" || symbol === "ETH") {
        const binance = await fetchBinanceQuote(symbol).catch(() => null);
        if (binance) return binance;
      }
      const result = await ctx.tool.finance_ticker(symbol, { interval: "1d" });
      const parsed = financeTickerContent.safeParse(result.content);
      const instrument = parsed.success ? parsed.data.instrument : null;
      if (!instrument || instrument.price == null) {
        throw new Error(`未取到 ${symbol} 的行情`);
      }
      const history = (instrument.history?.points ?? [])
        .filter((p): p is { date: string; close: number } => p.date != null && p.close != null)
        .slice(-30)
        .map((p) => ({ date: p.date, close: p.close }));
      return {
        symbol,
        name: instrument.name ?? symbol,
        price: instrument.price,
        change: instrument.change ?? null,
        changePercent: instrument.change_percent ?? null,
        high: instrument.high ?? null,
        low: instrument.low ?? null,
        currency: instrument.currency ?? null,
        marketStatus: instrument.market_status ?? null,
        asOf: instrument.as_of ?? null,
        sourceUrl: instrument.url ?? (parsed.success ? parsed.data.sources?.[0]?.url : null) ?? null,
        sourceLabel: symbol === "BTC" || symbol === "ETH" ? "行情源（币安不可达）" : null,
        historyJson: history.length ? JSON.stringify(history) : null,
      };
    },
    save: async (symbol, data) => {
      let historyJson = data.historyJson;
      if (!historyJson) {
        const existing = await db
          .select({ historyJson: schema.quotes.historyJson })
          .from(schema.quotes)
          .where(eq(schema.quotes.symbol, symbol));
        historyJson = existing[0]?.historyJson ?? null;
      }
      const row = { ...data, historyJson, updatedAt: new Date() };
      await db
        .insert(schema.quotes)
        .values(row)
        .onConflictDoUpdate({ target: schema.quotes.symbol, set: row });
    },
  });
}

// ---- Intel (web search + inference extraction) ----

function beijingToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

const SEARCH_TIMEOUT_MS = 40_000;
const INTEL_BUDGET_MS = 300_000;
const INTEL_RESERVE_MS = 20_000; // parsing + save headroom inside the budget

interface SearchHit { title: string; url: string; source: string; snippet: string }

// ctx.tool.web_search takes no AbortSignal (ToolSearchOptions is only
// since/until/language/location), so a timeout cannot cancel the underlying
// request — it only stops us waiting. Mitigations: per-group timeout,
// bounded concurrency (below), the 30-min intel throttle preventing rapid
// re-fires, and tracking abandoned searches here until they settle so the
// load is at least visible in logs instead of silent.
// Keyed by incrementing request id, not label: two overlapping refreshes
// can abandon the same label, and label-keying would let one settle
// delete the other's tracking entry.
const abandonedSearches = new Map<number, { label: string; at: number }>();
let abandonedSeq = 0;

// One search group with its own timeout, so a slow group degrades to
// partial_failed instead of eating the inference budget. Top 4 hits,
// 400-char snippets: keeps the extraction prompt lean (~35KB, not ~70KB).
async function searchGroup(
  ctx: Ctx, label: string, query: string,
  opts: { maxHits?: number; snippetChars?: number } = {},
): Promise<{ label: string; hits: SearchHit[] }> {
  const search = ctx.tool.web_search(query);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    search,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const id = ++abandonedSeq;
        abandonedSearches.set(id, { label, at: Date.now() });
        console.warn(
          `[intel] search "${label}" timed out after ${SEARCH_TIMEOUT_MS}ms; ` +
          `underlying request not cancellable, ${abandonedSearches.size} abandoned in flight`,
        );
        // Drop the tracking entry (and swallow late errors) once it settles.
        search.then(
          () => abandonedSearches.delete(id),
          () => abandonedSearches.delete(id),
        );
        reject(new Error(`${label} 搜索超时`));
      }, SEARCH_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
  const parsed = webSearchContent.safeParse(result.content);
  if (!parsed.success) throw new Error(`${label} 搜索结果格式异常`);
  const hits = (parsed.data.results ?? []).slice(0, opts.maxHits ?? 4).map((r) => ({
    title: r.title ?? "",
    url: r.url ?? "",
    source: r.source ?? "",
    snippet: (r.snippet ?? "").slice(0, opts.snippetChars ?? 400),
  }));
  return { label, hits };
}

// Format groups for the prompt, dropping hits already seen in an earlier
// group (same URL, or same title when no URL) so duplicates don't burn tokens.
function formatSearchBlocks(groups: { label: string; hits: SearchHit[] }[]): string {
  const seen = new Set<string>();
  return groups.map(({ label, hits }) => {
    const fresh = hits.filter((h) => {
      const key = h.url || h.title;
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (!fresh.length) return `## ${label}\n（无新结果）`;
    const lines = fresh.map((h, i) =>
      `[${label}${i + 1}] title: ${h.title}\nurl: ${h.url}\nsource: ${h.source}\nsnippet: ${h.snippet}`,
    );
    return `## ${label}\n${lines.join("\n\n")}`;
  }).join("\n\n");
}

function refreshIntel(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  return refreshData<Intel>(ctx, INTEL_KEY, {
    label: "日历与资金数据",
    timeoutMs: INTEL_BUDGET_MS,
    isEmpty: (d) =>
      d.etf == null && d.fear_greed == null && d.treasury.length === 0 &&
      d.earnings.length === 0 && d.econ.length === 0 && d.holidays.length === 0 &&
      d.fed == null && d.risks.length === 0,
    fetch: async () => {
      const startedAt = Date.now();
      const today = beijingToday();
      const monthYear = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Shanghai", month: "long", year: "numeric",
      }).format(new Date());
      // Earnings dates sit in calendar tables deep inside snippets, so
      // those groups keep more hits with longer snippets; the query names
      // the next two months, when the upcoming reports actually fall.
      const monthAhead = (n: number) => new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Shanghai", month: "long", year: "numeric",
      }).format(new Date(Date.now() + n * 30 * 86400_000));
      const earningsMonths = `${monthAhead(1)} ${monthAhead(2)}`;
      const searches: { label: string; query: string; maxHits?: number; snippetChars?: number }[] = [
        { label: "ETF资金流", query: `US spot Bitcoin ETF daily net flow latest trading day and previous days this week IBIT FBTC inflow outflow ${today}` },
        { label: "恐惧贪婪指数", query: `crypto fear and greed index today value ${today}` },
        { label: "财库公司持仓", query: `Strategy MSTR Strive ASST Twenty One XXI Metaplanet MARA Bitcoin holdings total BTC latest purchase or sale disclosure ${monthYear}` },
        // Two earnings groups: one 12-ticker query only surfaced 1 date in
        // the top snippets (2026-12-22/23 checks), starving the calendar.
        { label: "财报日期（七姐妹）", query: `big tech earnings calendar report dates AAPL MSFT NVDA AMZN GOOGL META TSLA ${earningsMonths}`, maxHits: 6, snippetChars: 1500 },
        { label: "财报日期（自选）", query: `MU Micron SNDK SanDisk MSTR Strategy ANT Anthropic SPCX SpaceX earnings report date ${earningsMonths}`, maxHits: 6, snippetChars: 1500 },
        { label: "经济数据日历", query: `US economic calendar next two weeks PCE CPI GDP jobs report Federal Reserve FOMC release dates times Eastern ${today}` },
        { label: "美股休市日历", query: `NYSE Nasdaq market holidays early close schedule next 60 days from ${today}` },
        { label: "美联储利率与FOMC", query: `Federal Reserve federal funds target rate range current last rate change next FOMC meeting dates CME FedWatch probability next meeting ${today}` },
        { label: "美联储资产负债表", query: `Federal Reserve balance sheet size QT quantitative tightening runoff status latest ${today}` },
        { label: "全球央行紧缩", query: `Bank of Japan policy rate ECB deposit rate US 10 year treasury yield level global central bank tightening latest ${monthYear}` },
        { label: "美元日元", query: `US dollar index DXY level USD JPY level Japan intervention carry trade unwind risk latest ${monthYear}` },
        { label: "霍尔木兹油价", query: `Strait of Hormuz tanker attack Brent crude oil price latest ${monthYear}` },
        { label: "AI债务信用", query: `Oracle free cash flow debt CDS CoreWeave CDS AI data center debt credit stress latest ${monthYear}` },
        { label: "美联储官员表态", query: `Kevin Warsh Federal Reserve Chair officials recent statements interest rates inflation ${monthYear} upcoming Fed speeches schedule` },
      ];
      // One failed search group degrades only its own section (kept from the
      // previous snapshot by the per-section merge); the rest still extract.
      // Bounded concurrency: at most 6 searches in flight, so a refresh
      // (plus any abandoned timed-out searches) can't burst the provider.
      const settled: PromiseSettledResult<{ label: string; hits: SearchHit[] }>[] =
        new Array(searches.length);
      let nextSearch = 0;
      await Promise.all(
        Array.from({ length: Math.min(6, searches.length) }, async () => {
          while (nextSearch < searches.length) {
            const idx = nextSearch++;
            const item = searches[idx];
            if (!item) break;
            try {
              settled[idx] = { status: "fulfilled", value: await searchGroup(ctx, item.label, item.query, item) };
            } catch (reason) {
              settled[idx] = { status: "rejected", reason };
            }
          }
        }),
      );
      const failedLabels: string[] = [];
      const groups = settled.map((r, idx) => {
        if (r.status === "fulfilled") return r.value;
        const label = searches[idx]?.label ?? "未知栏目";
        failedLabels.push(label);
        return { label, hits: [] as SearchHit[] };
      });
      const blocks = formatSearchBlocks(groups);
      const prompt = [
        `Today is ${today} (Asia/Shanghai). Extract structured financial-calendar facts from the search results below.`,
        `Rules: only include facts explicitly stated in the snippets; use null / empty arrays when not stated; never guess a date, number, or holding.`,
        `Copy source_url and source_title exactly from the result each fact came from.`,
        `etf: the most recent US spot BTC ETF daily net flow figure (signed USD millions); etf.history lists each recent trading day net flow explicitly stated in snippets, oldest first.`,
        `fear_greed: the most recent crypto fear & greed reading (prefer CoinMarketCap if present).`,
        `treasury: one entry per company among MSTR, ASST, XXI, 3350.T (Metaplanet), MARA when holdings or a recent disclosed buy/sell is stated. btc_holdings must be the exact disclosed holdings figure, never rounded to the nearest thousand (e.g. 44055, not 44000); when a snippet gives both a rounded headline figure and an exact count, use the exact count, and any holdings figure stated in latest_action_cn must match btc_holdings exactly. latest_action_cn states the disclosed fact only.`,
        `earnings: next upcoming earnings date per ticker among AAPL MSFT NVDA AMZN GOOGL META TSLA ANT MU SNDK SPCX MSTR, only dates on/after ${today}. Earnings calendar snippets contain tables listing many tickers — extract every one of these tickers whose date is stated anywhere in the snippets, not just the first.`,
        `econ: major US releases (PCE, CPI, PPI, GDP, jobs report, retail sales, FOMC decision, Fed speeches only if major) scheduled within the next 21 days from ${today}, with Eastern datetime. Convert any stated time to US Eastern 24h.`,
        `holidays: NYSE/Nasdaq full closures and early closes within the next 60 days from ${today}.`,
        `fed: current target range, last change, next FOMC dates, market-implied expectations (label source and as-of date in the sentence; fill expectations[] with each stated outcome probability and keep expectations_cn as the sourced sentence; if no probability figure is stated, leave both empty/null), balance sheet/QT-QE status, and up to 4 recent statements by Fed officials (Chair Kevin Warsh first; Warsh has been Fed Chair since 2026-05-22, succeeding Jerome Powell — never refer to Powell as the current chair) from the last 14 days.`,
        `econ: also include upcoming Fed speeches/events by major officials within the next 21 days when a date and Eastern time are stated, named like 美联储主席沃什讲话.`,
        `risks: exactly one entry per id when snippets state relevant facts: tightening (BOJ/ECB/Fed policy rates, market-implied probability of a hike at the next Fed meeting, US 10Y yield level), dollar_yen (DXY level/streak, USD/JPY level, intervention and carry-unwind tail risk), oil (Hormuz tanker attacks, Brent price, oil-inflation-hike chain), ai_debt (Oracle/CoreWeave FCF, debt, CDS levels, AI capex financing cost). fact_cn contains only confirmed facts with figures/dates; impact_cn explains relevance to BTC/ETH and ANT/NVDA/MU watchlist and prefixes inference with 推测：; next_cn gives the next validation point/date. Omit an id only if snippets state nothing about it.`,
        failedLabels.length
          ? `These search groups failed and have no data: ${failedLabels.join(", ")}. Leave the corresponding sections null/empty; do not fill them from other groups.`
          : ``,
        `cleared: list a section ONLY if snippets explicitly state its data is withdrawn or no longer applicable (e.g. an ETF discontinued, a company announcing it sold all BTC is treasury data with btc_holdings 0, not cleared). Absent or stale data is never cleared; when in doubt leave cleared empty.`,
        `Write Chinese text fields in Simplified Chinese. Do not include any investment advice, price predictions, or buy/sell recommendations anywhere.`,
        ``,
        blocks,
      ].join("\n");
      // Inference gets whatever budget remains after search, minus reserve
      // for parsing/saving, so the outer timeout never fires first.
      const elapsedMs = Date.now() - startedAt;
      const inferenceSecs = Math.min(
        240,
        Math.max(30, Math.floor((INTEL_BUDGET_MS - elapsedMs - INTEL_RESERVE_MS) / 1000)),
      );
      const extracted = await ctx.inference.complete(prompt, { schema: intelSchema, timeout_secs: inferenceSecs });
      return { ...extracted, partial_failed: failedLabels, section_updated_at: {}, section_state: {} };
    },
    save: async (data) => {
      // Merge per section (and per item/field where a section is a set):
      // anything the extraction came back empty or shell-only on keeps the
      // previously stored value instead of wiping good data.
      const prevRows = await db.select().from(schema.intel).where(eq(schema.intel.id, 1));
      let prev: Intel | null = null;
      if (prevRows[0]) {
        try {
          const parsed = intelSchema.safeParse(JSON.parse(prevRows[0].payloadJson));
          prev = parsed.success ? parsed.data : null;
        } catch {
          prev = null;
        }
      }
      const fedEmpty = (f: Intel["fed"]) =>
        f == null ||
        (f.target_range == null && f.last_change_cn == null && f.next_fomc_cn == null &&
          f.expectations.length === 0 && f.expectations_cn == null &&
          f.balance_sheet_cn == null && f.officials.length === 0);
      // A section only counts as refreshed when it carries real new content;
      // shell objects (non-null, core fields all null) never overwrite.
      const etfHasData = (e: Intel["etf"]) =>
        e != null &&
        (e.net_flow_usd_m != null || e.ibit_usd_m != null ||
          e.fbtc_usd_m != null || e.history.length > 0);
      const treasuryHasData = (t: Intel["treasury"][number]) =>
        t.btc_holdings != null || t.avg_cost_usd != null ||
        (t.latest_action_cn != null && t.latest_action_cn.trim() !== "") ||
        t.action_date != null;
      const riskHasData = (r: Intel["risks"][number]) =>
        r.title_cn.trim() !== "" && r.fact_cn.trim() !== "" &&
        r.impact_cn.trim() !== "" && r.next_cn.trim() !== "";
      const freshTreasury = data.treasury.filter(treasuryHasData);
      const freshRisks = data.risks.filter(riskHasData);
      // Calendar freshness counts only events still upcoming; an extraction
      // of purely past events is not new data. Empty calendar extraction
      // (search failed or model found nothing) retains the pruned old list
      // without refreshing its stamp, so it ages into the stale label —
      // only an explicit cleared[] confirms "no upcoming events".
      const freshEarnings = pruneEarnings(data.earnings);
      const freshEcon = pruneEcon(data.econ);
      const freshHolidays = pruneHolidays(data.holidays);
      const freshSections: Record<(typeof INTEL_SECTIONS)[number], boolean> = {
        etf: etfHasData(data.etf),
        fear_greed: data.fear_greed?.value != null,
        treasury: freshTreasury.length > 0,
        earnings: freshEarnings.length > 0,
        econ: freshEcon.length > 0,
        fed: !fedEmpty(data.fed),
        risks: freshRisks.length > 0,
        holidays: freshHolidays.length > 0,
      };
      // Explicitly-cleared sections count as fresh information too, but a
      // section that also brought new data is never cleared by the same run.
      const clearedSections = data.cleared.filter((k) => !freshSections[k]);
      const anyFresh =
        Object.values(freshSections).some(Boolean) || clearedSections.length > 0;

      let merged: Intel;
      if (!prev) {
        merged = {
          ...data,
          etf: etfHasData(data.etf) ? data.etf : null,
          treasury: freshTreasury,
          earnings: freshEarnings,
          econ: freshEcon,
          holidays: freshHolidays,
          risks: freshRisks,
        };
      } else {
        // ETF: field-level merge so a partial extraction (e.g. only IBIT)
        // doesn't null out the rest of the previous snapshot.
        const etf = etfHasData(data.etf) && data.etf
          ? {
              date: data.etf.date ?? prev.etf?.date ?? null,
              net_flow_usd_m: data.etf.net_flow_usd_m ?? prev.etf?.net_flow_usd_m ?? null,
              ibit_usd_m: data.etf.ibit_usd_m ?? prev.etf?.ibit_usd_m ?? null,
              fbtc_usd_m: data.etf.fbtc_usd_m ?? prev.etf?.fbtc_usd_m ?? null,
              note_cn: data.etf.note_cn ?? prev.etf?.note_cn ?? null,
              history: data.etf.history.length ? data.etf.history : prev.etf?.history ?? [],
              source_title: data.etf.source_title ?? prev.etf?.source_title ?? null,
              source_url: data.etf.source_url ?? prev.etf?.source_url ?? null,
            }
          : prev.etf;
        // Treasury: merge per company, field by field; shell entries and
        // missing companies keep their last disclosed values.
        const treasuryBySymbol = new Map(prev.treasury.map((t) => [t.symbol, t]));
        for (const t of freshTreasury) {
          const old = treasuryBySymbol.get(t.symbol);
          treasuryBySymbol.set(t.symbol, old
            ? {
                symbol: t.symbol,
                btc_holdings: t.btc_holdings ?? old.btc_holdings,
                avg_cost_usd: t.avg_cost_usd ?? old.avg_cost_usd,
                latest_action_cn: t.latest_action_cn ?? old.latest_action_cn,
                action_date: t.action_date ?? old.action_date,
                source_title: t.source_title ?? old.source_title,
                source_url: t.source_url ?? old.source_url,
              }
            : t);
        }
        // Risks: merge per id; returning 1 of 4 risks must not drop the
        // other 3. Canonical order keeps the radar layout stable.
        const RISK_ORDER = ["tightening", "dollar_yen", "oil", "ai_debt"] as const;
        const riskById = new Map(prev.risks.map((r) => [r.id, r]));
        for (const r of freshRisks) riskById.set(r.id, r);
        const risks = RISK_ORDER.flatMap((id) => {
          const r = riskById.get(id);
          return r ? [r] : [];
        });
        // Calendar sections merge per item, never wholesale: extraction
        // routinely returns a partial list (2026-12-22: earnings 8 -> 1,
        // 2026-12-23: holidays lost Jan 1), and replacing the whole list
        // with that fragment silently deletes verified entries.
        // Earnings: per symbol; a fresh date replaces the old one unless
        // it jumps implausibly far (>45 days) past a still-upcoming old
        // date, which usually means the snippet named a later quarter.
        const earningsBySymbol = new Map(
          pruneEarnings(prev.earnings).map((e) => [e.symbol, e]),
        );
        for (const e of freshEarnings) {
          const old = earningsBySymbol.get(e.symbol);
          const jumpDays = old
            ? (Date.parse(e.date) - Date.parse(old.date)) / 86400_000
            : 0;
          if (!old || old.date < etTodayStr() || Math.abs(jumpDays) <= 45) {
            earningsBySymbol.set(e.symbol, e);
          }
        }
        const earnings = [...earningsBySymbol.values()]
          .sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
        // Holidays: per ET date, fresh entry wins.
        const holidaysByDate = new Map(
          pruneHolidays(prev.holidays).map((h) => [h.date, h]),
        );
        for (const h of freshHolidays) holidaysByDate.set(h.date, h);
        const holidays = [...holidaysByDate.values()]
          .sort((a, b) => a.date.localeCompare(b.date));
        // Econ: per (datetime, name); a fresh entry also supersedes an old
        // entry at the same time sharing a core keyword, so reworded
        // duplicates of the same release don't accumulate.
        const ECON_KEYWORDS = ["PCE", "GDP", "CPI", "PPI", "就业", "失业金", "零售", "耐用品", "消费者信心", "FOMC", "国内生产总值"];
        const econKey = (e: Intel["econ"][number]) =>
          `${e.datetime_et}|${e.name_cn.replace(/[\s·・,，。:：()（）]/g, "")}`;
        const econByKey = new Map(pruneEcon(prev.econ).map((e) => [econKey(e), e]));
        for (const e of freshEcon) {
          for (const [k, old] of econByKey) {
            if (old.datetime_et === e.datetime_et &&
                ECON_KEYWORDS.some((w) => e.name_cn.includes(w) && old.name_cn.includes(w))) {
              econByKey.delete(k);
            }
          }
          econByKey.set(econKey(e), e);
        }
        const econ = [...econByKey.values()]
          .sort((a, b) => a.datetime_et.localeCompare(b.datetime_et))
          .slice(0, 40);
        merged = {
          partial_failed: data.partial_failed,
          section_updated_at: {},
          section_state: {},
          cleared: [],
          etf,
          fear_greed:
            data.fear_greed?.value != null ? data.fear_greed : prev.fear_greed,
          treasury: [...treasuryBySymbol.values()],
          earnings,
          econ,
          fed: fedEmpty(data.fed) ? prev.fed : data.fed,
          risks,
          holidays,
        };
      }
      // Apply explicit clears: drop the retained old value for sections
      // the source said are withdrawn (missing data alone never clears).
      for (const key of clearedSections) {
        if (key === "etf") merged.etf = null;
        else if (key === "fear_greed") merged.fear_greed = null;
        else if (key === "fed") merged.fed = null;
        else merged[key] = [];
      }
      // Headline holdings must match the exact count in the card body,
      // including retained rows extracted before this rule existed.
      merged.treasury = merged.treasury.map(reconcileTreasuryHoldings);
      // A calendar extraction covering only a fragment of the merged list
      // verified just that fragment; the retained remainder is unverified,
      // so the section neither stamps fresh nor reports "fresh" — it ages
      // into the stale label instead of masking partial coverage.
      const partialSections = new Set<string>();
      // Earnings completeness is judged against the expected ticker
      // coverage (watchlist minus QQQ), not the merged count: once the
      // stored list itself is fragmentary, a 1-of-1 extraction would
      // otherwise look complete and stamp fresh (2026-12-23 check).
      const EARNINGS_TICKERS = WATCHLIST.filter((s) => s !== "QQQ");
      if (freshEarnings.length > 0 &&
          (new Set(freshEarnings.map((e) => e.symbol)).size * 2 < EARNINGS_TICKERS.length ||
            merged.earnings.length * 2 < EARNINGS_TICKERS.length)) {
        partialSections.add("earnings");
      }
      if (freshHolidays.length > 0 &&
          new Set(freshHolidays.map((h) => h.date)).size < merged.holidays.length) {
        partialSections.add("holidays");
      }
      // Per-section data age: fresh or cleared sections stamp now; retained
      // sections keep their previous stamp so the UI can flag stale data
      // instead of old values silently living forever.
      const nowIso = new Date().toISOString();
      const prevSectionAt = prev?.section_updated_at ?? {};
      const prevStamp = prevRows[0]?.updatedAt.toISOString() ?? nowIso;
      const sectionHasData: Record<(typeof INTEL_SECTIONS)[number], boolean> = {
        etf: merged.etf != null,
        fear_greed: merged.fear_greed != null,
        treasury: merged.treasury.length > 0,
        earnings: merged.earnings.length > 0,
        econ: merged.econ.length > 0,
        fed: merged.fed != null,
        risks: merged.risks.length > 0,
        holidays: merged.holidays.length > 0,
      };
      // Stamps survive even when a section ends up empty (all events pruned
      // or explicitly cleared): the last-verified time is exactly what the
      // UI needs to age an empty section instead of losing track of it.
      merged.section_updated_at = Object.fromEntries(
        INTEL_SECTIONS.flatMap((key) => {
          const stamp = (freshSections[key] && !partialSections.has(key)) ||
              clearedSections.includes(key)
            ? nowIso
            : prevSectionAt[key] ?? (sectionHasData[key] ? prevStamp : undefined);
          return stamp ? [[key, stamp]] : [];
        }),
      );
      // Distinguish why a section looks the way it does: fresh data,
      // explicitly cleared, its search failed, retained-but-unverified
      // (stale), or naturally expired (had data, all of it pruned as past).
      const SECTION_SEARCH_LABELS: Record<(typeof INTEL_SECTIONS)[number], string[]> = {
        etf: ["ETF资金流"],
        fear_greed: ["恐惧贪婪指数"],
        treasury: ["财库公司持仓"],
        earnings: ["财报日期（七姐妹）", "财报日期（自选）"],
        econ: ["经济数据日历"],
        fed: ["美联储利率与FOMC", "美联储资产负债表", "美联储官员表态"],
        risks: ["全球央行紧缩", "美元日元", "霍尔木兹油价", "AI债务信用"],
        holidays: ["美股休市日历"],
      };
      const prevHadData: Record<(typeof INTEL_SECTIONS)[number], boolean> = {
        etf: prev?.etf != null,
        fear_greed: prev?.fear_greed != null,
        treasury: (prev?.treasury.length ?? 0) > 0,
        earnings: (prev?.earnings.length ?? 0) > 0,
        econ: (prev?.econ.length ?? 0) > 0,
        fed: prev?.fed != null,
        risks: (prev?.risks.length ?? 0) > 0,
        holidays: (prev?.holidays.length ?? 0) > 0,
      };
      merged.section_state = Object.fromEntries(
        INTEL_SECTIONS.map((key) => [
          key,
          freshSections[key] && !partialSections.has(key)
            ? "fresh"
            : clearedSections.includes(key)
              ? "cleared"
              : SECTION_SEARCH_LABELS[key].some((l) => data.partial_failed.includes(l))
                ? "failed"
                : sectionHasData[key]
                  ? "stale"
                  : prevHadData[key]
                    ? "expired"
                    : "stale",
        ]),
      );
      merged.cleared = [];
      const row = {
        id: 1,
        payloadJson: JSON.stringify(sanitizeIntelUrls(merged)),
        // Only claim freshness when at least one section actually brought
        // new data; an all-shell/empty extraction keeps the old timestamp
        // so "更新于" and the stale check stay honest.
        updatedAt: prev && !anyFresh && prevRows[0]
          ? prevRows[0].updatedAt
          : new Date(),
      };
      await db
        .insert(schema.intel)
        .values(row)
        .onConflictDoUpdate({ target: schema.intel.id, set: row });
    },
  });
}
