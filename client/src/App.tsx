import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bar, BarChart, Cell, LabelList, Line, LineChart, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { api, type ApiResponse } from "./api";
import { Building3D, type Crew3DInput, type ScreenData } from "./Building3D";

type Dashboard = ApiResponse<typeof api, "getDashboard">;
type Quote = Dashboard["quotes"][number];
type Intel = NonNullable<Dashboard["intel"]>;

const CN_NAME: Record<string, string> = {
  BTC: "比特币", ETH: "以太坊",
  AAPL: "苹果", MSFT: "微软", NVDA: "英伟达", AMZN: "亚马逊",
  GOOGL: "谷歌", META: "Meta", TSLA: "特斯拉",
  ANT: "Anthropic", MU: "美光", SNDK: "闪迪", SPCX: "SpaceX",
  QQQ: "纳指100 ETF", MSTR: "Strategy",
  ASST: "Strive", XXI: "Twenty One", "3350.T": "Metaplanet", MARA: "MARA 矿业",
};
const MAG7 = ["AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA"];
const PICKS = ["ANT", "MU", "SNDK", "SPCX", "QQQ", "MSTR"];
const TREASURY = ["MSTR", "ASST", "XXI", "3350.T", "MARA"];
const UP = "#12a150";
const DOWN = "#e5484d";
// Status semantics, distinct from price direction: open = green on green,
// alert/important = red on red. Never reuse UP/DOWN crosswise for these.
const STATUS_OPEN_FG = UP;
const ALERT_FG = DOWN;
const AMBER = "#d99a06";

// ---------- formatting ----------

function fmtPrice(v: number | null | undefined, symbol?: string): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const digits = symbol === "BTC" ? 0 : v >= 1000 ? 0 : 2;
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}
const CURRENCY_SYMBOL: Record<string, string> = {
  USD: "$", USDT: "$", JPY: "¥", CNY: "¥", HKD: "HK$", EUR: "€", GBP: "£",
};
function currencySymbol(code: string | null | undefined): string {
  if (!code) return "$";
  return CURRENCY_SYMBOL[code] ?? `${code} `;
}
function fmtSigned(v: unknown, unit: string): string {
  const n = Number(v);
  return Number.isFinite(n) ? `${n > 0 ? "+" : ""}${n.toFixed(1)}${unit}` : "—";
}
function pctColor(v: number | null | undefined): string {
  if (v == null || v === 0) return "var(--dim)";
  return v > 0 ? "var(--up)" : "var(--down)";
}
const bjFmt = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "numeric", day: "numeric",
  hour: "2-digit", minute: "2-digit", hour12: false,
});
const bjDateFmt = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", weekday: "short",
});
function fmtBj(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : bjFmt.format(d);
}
// A retained section whose last fresh extraction is over a week old is
// flagged in place, so merged old values never silently pass as current.
function staleSectionLabel(intel: Intel | null, key: string): string | null {
  const iso = intel?.section_updated_at?.[key];
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!at || Date.now() - at <= 7 * 86400_000) return null;
  return `数据较旧 · 截至 ${fmtBj(iso)} 更新`;
}
// Age label for empty sections: shown regardless of age, with the state
// (confirmed none / search failed / naturally expired) when known.
function sectionAgeLabel(intel: Intel | null, key: string): string | null {
  const iso = intel?.section_updated_at?.[key];
  if (!iso || !Date.parse(iso)) return null;
  const state = intel?.section_state?.[key];
  const stateCn =
    state === "cleared" ? "来源已撤回 / 不再适用 · "
    : state === "failed" ? "上次搜索失败，未验证 · "
    : state === "expired" ? "事件已自然过期 · "
    : "";
  return `${stateCn}截至 ${fmtBj(iso)} 更新`;
}

function etToDate(wall: string): Date | null {
  const m = wall.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return null;
  const [, y = "1970", mo = "1", d = "1", h = "0", mi = "0"] = m;
  const target = Date.UTC(+y, +mo - 1, +d, +h, +mi);
  let guess = target + 5 * 3600_000;
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", hour12: false,
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }).formatToParts(new Date(guess));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const seen = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"));
    const diff = target - seen;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}
function etToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}
function addDays(dateStr: string, n: number): string {
  const [y = 1970, m = 1, d = 1] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const WEEK_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
function weekdayOf(dateStr: string): number {
  const [y = 1970, m = 1, d = 1] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
function shortDate(dateStr: string): string {
  const [, m = "?", d = "?"] = dateStr.split("-");
  return `${Number(m)}月${Number(d)}日`;
}
function daysUntil(dateStr: string): number {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  const toMs = (s: string) => {
    const [y = 1970, m = 1, d = 1] = s.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((toMs(dateStr) - toMs(today)) / 86400_000);
}

// ---------- chart pieces ----------

function SourceLink({ title, url }: { title?: string | null; url?: string | null }) {
  // Only http(s) source links render; anything else (e.g. a javascript: URL
  // slipped through extraction) is dropped.
  if (!url || !/^https?:\/\//i.test(url)) return null;
  let host = title ?? "";
  if (!host) {
    try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { host = "来源"; }
  }
  return (
    <a href={url} target="_blank" rel="noreferrer" className="text-xs text-[var(--dim)] underline decoration-dotted underline-offset-2">
      来源：{host}
    </a>
  );
}

function SectionTitle({ id, children, extra }: { id: string; children: string; extra?: string }) {
  return (
    <div id={id} className="flex scroll-mt-32 items-baseline justify-between pt-8 pb-3">
      <h2 className="text-lg font-semibold text-[var(--text)]">{children}</h2>
      {extra && <span className="text-xs text-[var(--dim)]">{extra}</span>}
    </div>
  );
}

const tooltipStyle = {
  background: "var(--surface)", border: "1px solid var(--border)",
  borderRadius: 10, color: "var(--text)", fontSize: 13,
} as const;

/** BTC 30-day line chart with labeled axis. */
function PriceChart({ q, height = 170 }: { q: Quote; height?: number }) {
  const data = q.history.map((p) => ({ date: p.date.slice(5), close: p.close }));
  if (data.length < 2) return null;
  const up = (q.changePercent ?? 0) >= 0;
  const closes = data.map((d) => d.close);
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const pad = (max - min) * 0.08 || max * 0.01;
  return (
    <div>
      <ResponsiveContainer width="100%" height={height}>
        <LineChart data={data} margin={{ top: 8, right: 6, bottom: 0, left: 0 }}>
          <XAxis dataKey="date" tick={{ fontSize: 11, fill: "var(--dim)" }} tickLine={false} axisLine={false} minTickGap={40} />
          <YAxis
            domain={[min - pad, max + pad]} width={52}
            tick={{ fontSize: 11, fill: "var(--dim)" }} tickLine={false} axisLine={false}
            tickFormatter={(v: number) => `$${Math.round(v / 100) / 10}k`}
          />
          <Tooltip
            contentStyle={tooltipStyle}
            formatter={(v) => [`$${fmtPrice(Number(v), q.symbol)}`, "收盘"]}
            labelFormatter={(l) => `${l}`}
          />
          <Line type="monotone" dataKey="close" stroke={up ? UP : DOWN} strokeWidth={2.2} dot={false} />
        </LineChart>
      </ResponsiveContainer>
      <div className="num flex justify-between text-xs text-[var(--dim)]">
        <span>{q.history[0]?.date}</span>
        <span>近 {data.length} 日收盘 · 高 ${fmtPrice(max, q.symbol)} / 低 ${fmtPrice(min, q.symbol)}</span>
        <span>{q.history[q.history.length - 1]?.date}</span>
      </div>
    </div>
  );
}

/** Tiny sparkline inside a heatmap tile. */
function TileSpark({ q, stroke }: { q: Quote; stroke: string }) {
  if (q.history.length < 2) return <div className="h-7" />;
  const data = q.history.slice(-20).map((p) => ({ close: p.close }));
  return (
    <ResponsiveContainer width="100%" height={28}>
      <LineChart data={data} margin={{ top: 2, right: 0, bottom: 2, left: 0 }}>
        <YAxis hide domain={["dataMin", "dataMax"]} />
        <Line type="monotone" dataKey="close" stroke={stroke} strokeWidth={1.6} dot={false} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

/** Heatmap tile: background intensity encodes |% change|, red up / green down. */
function HeatTile({ q }: { q: Quote | undefined }) {
  if (!q) return null;
  const pct = q.changePercent ?? 0;
  const alpha = Math.min(0.88, 0.12 + (Math.abs(pct) / 10) * 0.76);
  const bg = pct >= 0 ? `rgba(18,161,80,${alpha})` : `rgba(229,72,77,${alpha})`;
  const strong = alpha >= 0.42;
  const fg = strong ? "#ffffff" : "var(--text)";
  const sub = strong ? "rgba(255,255,255,0.85)" : "var(--dim)";
  return (
    <div className="rounded-xl p-2.5" style={{ background: bg, color: fg }}>
      <div className="flex items-baseline justify-between gap-1">
        <span className="num text-sm font-bold">{q.symbol}</span>
        <span className="truncate text-xs" style={{ color: sub }}>{CN_NAME[q.symbol] ?? ""}</span>
      </div>
      <div className="num mt-0.5 text-lg font-bold leading-tight">{fmtPct(q.changePercent)}</div>
      <div className="num text-xs" style={{ color: sub }}>
        {currencySymbol(q.currency)}{fmtPrice(q.price, q.symbol)}
      </div>
      <TileSpark q={q} stroke={strong ? "#ffffff" : pct >= 0 ? UP : DOWN} />
    </div>
  );
}

/** Semicircular fear & greed gauge with needle. */
function FearGauge({ value, label }: { value: number; label: string | null }) {
  const angle = Math.PI * (1 - Math.min(100, Math.max(0, value)) / 100);
  const cx = 100, cy = 92, r = 78;
  const nx = cx + (r - 16) * Math.cos(angle);
  const ny = cy - (r - 16) * Math.sin(angle);
  const arc = (from: number, to: number, color: string) => {
    const a1 = Math.PI * (1 - from / 100);
    const a2 = Math.PI * (1 - to / 100);
    const x1 = cx + r * Math.cos(a1), y1 = cy - r * Math.sin(a1);
    const x2 = cx + r * Math.cos(a2), y2 = cy - r * Math.sin(a2);
    return <path d={`M ${x1} ${y1} A ${r} ${r} 0 0 1 ${x2} ${y2}`} fill="none" stroke={color} strokeWidth={15} strokeLinecap="butt" />;
  };
  return (
    <div className="mx-auto max-w-[230px]">
      <svg viewBox="0 0 200 108" className="w-full" role="img" aria-label={`恐惧贪婪指数 ${value} ${label ?? ""}`}>
        {arc(0, 25, "#ea3943")}
        {arc(25, 45, "#f07d2b")}
        {arc(45, 55, "#f0b90b")}
        {arc(55, 75, "#8bc34a")}
        {arc(75, 100, "#16c784")}
        <line x1={cx} y1={cy} x2={nx} y2={ny} stroke="var(--text)" strokeWidth={3} strokeLinecap="round" />
        <circle cx={cx} cy={cy} r={6} fill="var(--text)" />
        <text x={cx} y={cy - 22} textAnchor="middle" fontSize={30} fontWeight={700} fill="var(--text)">{value}</text>
      </svg>
      <div className="flex justify-between text-xs text-[var(--dim)]">
        <span>极度恐惧</span>
        <span className="font-medium text-[var(--text)]">{label ?? ""}</span>
        <span>极度贪婪</span>
      </div>
    </div>
  );
}

/** Horizontal signed bars (ETF components / expectations). */
function SignedBars({ rows, unit }: { rows: { name: string; value: number }[]; unit: string }) {
  if (rows.length === 0) return null;
  return (
    <ResponsiveContainer width="100%" height={rows.length * 38 + 12}>
      <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 44, bottom: 4, left: 4 }}>
        <XAxis type="number" hide />
        <YAxis type="category" dataKey="name" width={64} tick={{ fontSize: 13, fill: "var(--text)" }} tickLine={false} axisLine={false} />
        <Tooltip contentStyle={tooltipStyle} formatter={(v) => [fmtSigned(v, unit), ""]} />
        <ReferenceLine x={0} stroke="var(--border)" />
        <Bar dataKey="value" radius={[4, 4, 4, 4]} barSize={18}>
          {rows.map((r) => <Cell key={r.name} fill={r.value >= 0 ? UP : DOWN} />)}
          <LabelList
            dataKey="value" position="right"
            formatter={(v: unknown) => fmtSigned(v, unit)}
            style={{ fontSize: 12, fill: "var(--dim)" }}
          />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

// ---------- US market open/closed ----------

interface MarketDay {
  etDate: string;
  status: "open" | "early" | "closed";
  reason: string;
  openBj: Date | null;
  closeBj: Date | null;
}
function marketDays(holidays: Intel["holidays"], count = 10): MarketDay[] {
  const byDate = new Map(holidays.map((h) => [h.date, h]));
  const start = etToday();
  const days: MarketDay[] = [];
  for (let i = 0; days.length < count && i < count + 7; i++) {
    const etDate = addDays(start, i);
    const wd = weekdayOf(etDate);
    const hol = byDate.get(etDate);
    if (wd === 0 || wd === 6) {
      days.push({ etDate, status: "closed", reason: "周末", openBj: null, closeBj: null });
    } else if (hol?.type === "closed") {
      days.push({ etDate, status: "closed", reason: hol.name_cn, openBj: null, closeBj: null });
    } else if (hol?.type === "early_close") {
      days.push({
        etDate, status: "early", reason: `${hol.name_cn}·提前收盘`,
        openBj: etToDate(`${etDate} 09:30`),
        closeBj: etToDate(`${etDate} ${hol.close_time_et ?? "13:00"}`),
      });
    } else {
      days.push({
        etDate, status: "open", reason: "正常开盘",
        openBj: etToDate(`${etDate} 09:30`),
        closeBj: etToDate(`${etDate} 16:00`),
      });
    }
  }
  return days;
}

// Verified near-term NYSE closures (ET dates) mirroring CURATED_CAL, so the
// strip never calls a known holiday an open day when an intel snapshot
// only carries part of the holiday list (2026-12-23: Jan 1 showed 开盘).
const CURATED_MARKET_HOLIDAYS: Intel["holidays"] = [
  { date: "2026-12-24", type: "early_close", name_cn: "圣诞前夕", close_time_et: "13:00", source_title: null, source_url: null },
  { date: "2026-12-25", type: "closed", name_cn: "圣诞节", close_time_et: null, source_title: null, source_url: null },
  { date: "2027-01-01", type: "closed", name_cn: "元旦", close_time_et: null, source_title: null, source_url: null },
];

function MarketStrip({ intel }: { intel: Intel | null }) {
  // Recompute against the clock every minute so 未开盘/盘中/已收盘 and the
  // date strip stay right while the page sits open across a session boundary.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  const minute = Math.floor(nowMs / 60_000);
  const days = useMemo(
    () => {
      const byDate = new Map(CURATED_MARKET_HOLIDAYS.map((h) => [h.date, h]));
      for (const h of intel?.holidays ?? []) byDate.set(h.date, h);
      return marketDays([...byDate.values()]);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [intel, minute],
  );
  const sessions = days.filter(
    (d): d is MarketDay & { openBj: Date; closeBj: Date } => d.openBj != null && d.closeBj != null,
  );
  const current = sessions.find((d) => nowMs >= d.openBj.getTime() && nowMs < d.closeBj.getTime());
  const next = sessions.find((d) => d.openBj.getTime() > nowMs);
  return (
    <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold">美股开市</h2>
        {current ? (
          <p className="text-sm text-[var(--dim)]">
            美股<span className="font-medium text-[var(--up)]">盘中</span>：北京时间{" "}
            <span className="num font-medium text-[var(--text)]">
              {bjDateFmt.format(current.closeBj)} {bjFmt.format(current.closeBj).split(" ").pop()}
            </span>{" "}
            {current.status === "early" ? "提前收盘" : "收盘"}
          </p>
        ) : next ? (
          <p className="text-sm text-[var(--dim)]">
            下一交易时段：北京时间{" "}
            <span className="num font-medium text-[var(--text)]">
              {bjDateFmt.format(next.openBj)} {bjFmt.format(next.openBj).split(" ").pop()}
            </span>{" "}
            开盘{next.status === "early" ? `，${bjFmt.format(next.closeBj)} 提前收盘` : ""}
          </p>
        ) : (
          <p className="text-sm text-[var(--dim)]">未来几天无交易日</p>
        )}
      </div>
      <div className="mt-3 grid grid-cols-5 gap-1.5 sm:grid-cols-10">
        {days.map((d) => (
          <div
            key={d.etDate}
            className="rounded-lg px-1 py-2 text-center"
            title={`${shortDate(d.etDate)} ${d.reason}`}
            style={{
              background: d.status === "open" ? "rgba(18,161,80,0.16)"
                : d.status === "early" ? "rgba(217,154,6,0.20)" : "var(--surface-2)",
            }}
          >
            <div className="text-xs text-[var(--dim)]">{WEEK_CN[weekdayOf(d.etDate)]}</div>
            <div className="num text-sm font-medium">{shortDate(d.etDate).replace("月", "/").replace("日", "")}</div>
            <div
              className="mt-0.5 text-xs font-semibold"
              style={{ color: d.status === "open" ? STATUS_OPEN_FG : d.status === "early" ? AMBER : "var(--dim)" }}
            >
              {d.status === "open" ? "开盘" : d.status === "early" ? "提前收" : "休市"}
            </div>
          </div>
        ))}
      </div>
      {days.some((d) => d.status !== "open" && d.reason !== "周末") && (
        <p className="mt-2 text-xs text-[var(--dim)]">
          {days.filter((d) => d.reason !== "周末" && d.status !== "open")
            .map((d) => `${shortDate(d.etDate)} ${d.reason}`).join("；")}
        </p>
      )}
    </section>
  );
}

// ---------- scheduled tasks ----------

interface Task { times: string; name: string; covers: string; rule: string; ruleKind: "always" | "important" | "silent" }
const TASKS: Task[] = [
  { times: "08:04", name: "美股七姐妹及自选股跟踪", covers: "AAPL MSFT NVDA AMZN GOOGL META TSLA + ANT MU SNDK SPCX QQQ MSTR 的价格、财报与重要消息，开头先报今晚美股开/休市", rule: "每天必报", ruleKind: "always" },
  { times: "09:06", name: "每日晨间简报", covers: "AI 工具更新 + BTC/ETH 价格与市场动静", rule: "每天必报", ruleKind: "always" },
  { times: "10:06 · 15:13 · 21:11", name: "盯特朗普和马斯克发言", covers: "特朗普演讲与社交媒体发言、马斯克 X 帖子", rule: "白天重要才报，晚间全天汇总必报", ruleKind: "important" },
  { times: "10:48 · 14:31 · 16:41 · 18:45", name: "重要信息快速检查", covers: "扫描全部关注领域（BTC、特朗普马斯克、孙宇晨、财库公司、美股自选、AI 工具）", rule: "重大消息立刻报，无事静默", ruleKind: "silent" },
  { times: "12:48 · 20:50", name: "BTC 利多利空信息", covers: "BTC 相关利多/利空消息，晚间分利多、利空汇总", rule: "中午重大才报，晚间汇总必报", ruleKind: "important" },
  { times: "19:29", name: "孙宇晨动态", covers: "博主/播客采访他对 BTC 未来的看法，及重要动态", rule: "无新动态静默", ruleKind: "silent" },
  { times: "20:05", name: "BTC 财库公司买卖信号", covers: "Strategy、Strive、Twenty One、Metaplanet、MARA 等公司的 BTC 买入/卖出披露", rule: "无动作静默", ruleKind: "silent" },
];
const RULE_COLOR: Record<Task["ruleKind"], string> = {
  always: UP, important: AMBER, silent: "#8b98a5",
};

function TaskList() {
  // Minute tick so the now-line and next-run labels advance while open.
  const [, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => {
    const t = window.setInterval(() => {
      const bucket = Math.floor(Date.now() / 60_000);
      setMinute((prev) => (prev === bucket ? prev : bucket));
    }, 10_000);
    return () => window.clearInterval(t);
  }, []);
  const marks = TASKS.flatMap((t) =>
    t.times.split("·").map((s) => {
      const [h = 0, m = 0] = s.trim().split(":").map(Number);
      return { frac: (h * 60 + m) / 1440, color: RULE_COLOR[t.ruleKind], label: `${s.trim()} ${t.name}` };
    }),
  );
  const nowBj = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date());
  const [nh = 0, nm = 0] = nowBj.split(":").map(Number);
  const nowFrac = (nh * 60 + nm) / 1440;
  return (
    <div className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-4">
      <div className="relative mb-1 h-8" aria-label="一天 24 小时任务分布">
        <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[var(--surface-2)]" />
        {marks.map((mk) => (
          <span
            key={mk.label} title={mk.label}
            className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--surface)]"
            style={{ left: `${mk.frac * 100}%`, background: mk.color }}
          />
        ))}
        <span
          className="absolute top-0 h-full w-0.5 bg-[var(--text)] opacity-60"
          style={{ left: `${nowFrac * 100}%` }} title={`现在 ${nowBj}`}
        />
      </div>
      <div className="num mb-2 flex justify-between text-xs text-[var(--dim)]">
        <span>0时</span><span>6时</span><span>12时</span><span>18时</span><span>24时</span>
      </div>
      <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--dim)]">
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ background: UP }} />必报</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ background: AMBER }} />重要才报</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ background: "#8b98a5" }} />无事静默</span>
        <span>竖线为现在（北京时间 {nowBj}）</span>
      </div>
      {TASKS.map((t) => (
        <div key={t.name} className="relative flex gap-3 border-t border-[var(--border)] py-3">
          <span
            className="mt-1.5 h-3 w-3 shrink-0 rounded-full"
            style={{ background: RULE_COLOR[t.ruleKind] }}
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="num font-semibold">{t.times}</span>
              <span className="font-medium">{t.name}</span>
              <span className="text-xs font-medium" style={{ color: RULE_COLOR[t.ruleKind] }}>{t.rule}</span>
            </div>
            <p className="mt-0.5 text-sm text-[var(--dim)]">{t.covers}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------- calendar timeline ----------

type CalKind = "econ" | "earnings" | "market" | "fed";
interface CalItem {
  date: string; // Beijing date YYYY-MM-DD
  timeBj: string; // Beijing time label, "" when all-day
  kind: CalKind;
  title: string;
  detail: string;
  importance: "高" | "中" | "低" | null;
  marketTag: "开盘" | "休市" | "提前收盘" | null;
  sourceTitle: string | null;
  sourceUrl: string | null;
}

/** Verified near-term events (Beijing time), curated so the calendar is
 *  complete even when a refresh snapshot misses an item. Intel items that
 *  duplicate these (same date + keyword) are de-duplicated below. */
const CURATED_CAL: CalItem[] = [
  { date: "2026-12-21", timeBj: "22:30", kind: "market", title: "ANT 加入纳斯达克100 · 指数调仓生效", detail: "美股开盘时生效，标普500与纳指100调仓同日生效，QQQ 权重随之变化", importance: "高", marketTag: "开盘", sourceTitle: null, sourceUrl: null },
  { date: "2026-12-22", timeBj: "23:00", kind: "econ", title: "美国消费者信心指数", detail: "北京时间 23:00 公布", importance: "中", marketTag: null, sourceTitle: null, sourceUrl: null },
  { date: "2026-12-23", timeBj: "21:30", kind: "econ", title: "美国 PCE 物价指数 + 三季度 GDP 终值 + 耐用品订单", detail: "圣诞前最重一组数据，北京时间 21:30 同步公布", importance: "高", marketTag: null, sourceTitle: null, sourceUrl: null },
  { date: "2026-12-24", timeBj: "21:30", kind: "econ", title: "美国初请失业金人数", detail: "北京时间 21:30 公布", importance: "中", marketTag: null, sourceTitle: null, sourceUrl: null },
  { date: "2026-12-25", timeBj: "02:00", kind: "market", title: "美股提前收盘（圣诞夜）", detail: "美东 12月24日 13:00 提前收盘，即北京时间 12月25日 02:00", importance: "中", marketTag: "提前收盘", sourceTitle: null, sourceUrl: null },
  { date: "2026-12-25", timeBj: "", kind: "market", title: "圣诞节 · 美股休市", detail: "全天休市，ETF 资金流断档", importance: "中", marketTag: "休市", sourceTitle: null, sourceUrl: null },
  { date: "2027-01-01", timeBj: "", kind: "market", title: "元旦 · 美股休市", detail: "全天休市", importance: "中", marketTag: "休市", sourceTitle: null, sourceUrl: null },
  { date: "2027-01-27", timeBj: "", kind: "fed", title: "FOMC 利率决议", detail: "主席凯文·沃什主持，当前利率 4.00%–4.25%", importance: "高", marketTag: null, sourceTitle: null, sourceUrl: null },
];
const CURATED_KEYS: [string, string[]][] = [
  ["2026-12-21", ["纳斯达克100", "纳指100", "ANT", "调仓"]],
  ["2026-12-23", ["PCE", "GDP", "耐用品", "国内生产总值", "物价指数"]],
  ["2026-12-22", ["消费者信心"]],
  ["2026-12-24", ["初请", "失业金"]],
  ["2027-01-27", ["FOMC"]],
];

function weekLabel(dateStr: string): string {
  const [y = 1970, m = 1, d = 1] = dateStr.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const monday = addDays(dateStr, -((dow + 6) % 7));
  const sunday = addDays(monday, 6);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
  const tdow = weekdayOf(today);
  const thisMonday = addDays(today, -((tdow + 6) % 7));
  const diffWeeks = Math.round(
    (Date.parse(`${monday}T00:00:00Z`) - Date.parse(`${thisMonday}T00:00:00Z`)) / (7 * 86400_000),
  );
  const range = `${shortDate(monday)}–${shortDate(sunday)}`;
  if (diffWeeks === 0) return `本周（${range}）`;
  if (diffWeeks === -1) return `上周（${range}）`;
  if (diffWeeks < -1) return `${range} 当周（已过去）`;
  if (diffWeeks === 1) return `下周（${range}）`;
  return `${range} 当周`;
}

const CAL_COLOR: Record<CalKind, string> = {
  econ: AMBER, earnings: "#4f8ff7", market: "#2ebd85", fed: "#ff8a2a",
};

function CalendarTimeline({ intel, refreshing }: { intel: Intel | null; refreshing: boolean }) {
  // Only curated market-closure entries dedupe intel holidays (an econ or
  // FOMC item on the same date must not swallow a holiday).
  const chairName =
    intel?.fed?.officials.find((o) => /Warsh|沃什/.test(o.name))?.name ?? "凯文·沃什";
  const curatedHolidayDates = new Set(
    CURATED_CAL.filter((c) => c.marketTag === "休市" || c.marketTag === "提前收盘").map((c) => c.date),
  );
  const items: CalItem[] = [
    ...CURATED_CAL.map((c) =>
      c.kind === "fed"
        ? { ...c, detail: `主席${chairName}主持，当前利率 ${intel?.fed?.target_range ?? "4.00%–4.25%"}` }
        : c,
    ),
    ...(intel?.econ ?? []).flatMap((e) => {
      const bj = etToDate(e.datetime_et);
      const date = bj
        ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(bj)
        : e.datetime_et.slice(0, 10);
      const dup = CURATED_KEYS.some(
        ([d, keys]) => d === date && keys.some((k) => e.name_cn.includes(k)),
      );
      if (dup) return [];
      return [{
        date,
        timeBj: bj ? (bjFmt.format(bj).split(" ").pop() ?? "") : "",
        kind: "econ" as const,
        title: e.name_cn,
        detail: bj ? `北京时间 ${bjDateFmt.format(bj)} ${bjFmt.format(bj).split(" ").pop()} 公布` : e.datetime_et,
        importance: e.importance,
        marketTag: null,
        sourceTitle: e.source_title, sourceUrl: e.source_url,
      }];
    }),
    ...(intel?.holidays ?? []).flatMap((h) => {
      const bj = h.type === "early_close" ? etToDate(`${h.date} ${h.close_time_et ?? "13:00"}`) : null;
      // Compare in Beijing dates (curated entries are Beijing-dated);
      // full closures keep their ET date as the Beijing calendar date.
      const bjDate = bj
        ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(bj)
        : h.date;
      if (curatedHolidayDates.has(bjDate)) return [];
      return [{
        date: bjDate,
        timeBj: bj ? (bjFmt.format(bj).split(" ").pop() ?? "") : "",
        kind: "market" as const,
        title: h.type === "early_close" ? `${h.name_cn} · 美股提前收盘` : `${h.name_cn} · 美股休市`,
        detail: bj ? `北京时间 ${bjDateFmt.format(bj)} ${bjFmt.format(bj).split(" ").pop()} 收盘` : "全天休市",
        importance: "中" as const,
        marketTag: h.type === "early_close" ? ("提前收盘" as const) : ("休市" as const),
        sourceTitle: h.source_title, sourceUrl: h.source_url,
      }];
    }),
    ...(intel?.earnings ?? []).map((e) => ({
      date: e.date,
      timeBj: "",
      kind: "earnings" as const,
      title: `${e.symbol} ${CN_NAME[e.symbol] ?? ""} 财报${e.confirmed === true ? "" : "（预计）"}`,
      detail: `美东 ${shortDate(e.date)} ${WEEK_CN[weekdayOf(e.date)]} · ${e.timing_cn ?? "时间待定"}${e.confirmed === true ? " · 已确认" : " · 日期为预计"}`,
      importance: null,
      marketTag: null,
      sourceTitle: e.source_title, sourceUrl: e.source_url,
    })),
  ]
    .filter((it) => daysUntil(it.date) >= 0)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.timeBj || "24:00").localeCompare(b.timeBj || "24:00"));

  if (items.length === 0) {
    const stale = (["earnings", "econ", "holidays"] as const)
      .map((k) => sectionAgeLabel(intel, k))
      .find(Boolean);
    return (
      <section className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
        <p className="text-sm text-[var(--dim)]">{refreshing ? "刷新中…" : "暂无即将到来的事件"}</p>
        {stale && <p className="mt-1 text-xs font-medium text-[var(--amber)]">{stale}</p>}
      </section>
    );
  }
  const groups: { label: string; rows: CalItem[] }[] = [];
  for (const it of items) {
    const label = weekLabel(it.date);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.rows.push(it);
    else groups.push({ label, rows: [it] });
  }
  return (
    <section className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3">
      <div className="mb-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--dim)]">
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ background: AMBER }} />经济数据</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ background: "#4f8ff7" }} />财报（预计日期已标注）</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ background: "#2ebd85" }} />开盘/休市</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ background: "#ff8a2a" }} />美联储</span>
        <span>时间均为北京时间</span>
      </div>
      {([["earnings", "财报"], ["econ", "经济数据"], ["holidays", "休市日历"]] as const).map(
        ([key, label]) => {
          const stale = staleSectionLabel(intel, key);
          return stale ? (
            <p key={key} className="text-xs font-medium text-[var(--amber)]">{label}{stale}</p>
          ) : null;
        },
      )}
      {intel && intel.earnings.length > 0 && intel.earnings.length <= 5 && (
        <p className="text-xs font-medium text-[var(--amber)]">
          财报覆盖不全 · 目前只有 {intel.earnings.length} 家，下次刷新补全
        </p>
      )}
      {groups.map((grp) => (
        <div key={grp.label}>
          <h3 className="pt-3 pb-1 text-sm font-semibold text-[var(--dim)]">{grp.label}</h3>
          <div className="relative ml-1.5 border-l-2 border-[var(--border)] pl-5">
            {grp.rows.map((it, i) => {
              const d = daysUntil(it.date);
              return (
                <div key={`${it.date}-${it.title}-${i}`} className="relative py-2.5">
                  <span
                    className="absolute top-4 h-3 w-3 rounded-full border-2 border-[var(--surface)]"
                    style={{ left: -27, background: CAL_COLOR[it.kind] }}
                  />
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="num text-sm font-semibold">
                      {shortDate(it.date)} {WEEK_CN[weekdayOf(it.date)]}{it.timeBj ? ` ${it.timeBj}` : ""}
                    </span>
                    <span className="font-medium">{it.title}</span>
                    {it.importance === "高" && (
                      <span className="rounded-full px-2 py-0.5 text-xs font-semibold" style={{ background: "rgba(229,72,77,0.18)", color: ALERT_FG }}>
                        重要
                      </span>
                    )}
                    {it.importance === "中" && (
                      <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: "rgba(217,154,6,0.18)", color: AMBER }}>
                        提醒
                      </span>
                    )}
                    {it.marketTag && (
                      <span
                        className="rounded-full px-2 py-0.5 text-xs font-semibold"
                        style={{
                          background: it.marketTag === "休市" ? "var(--surface-2)"
                            : it.marketTag === "提前收盘" ? "rgba(217,154,6,0.2)" : "rgba(18,161,80,0.18)",
                          color: it.marketTag === "休市" ? "var(--dim)"
                            : it.marketTag === "提前收盘" ? AMBER : STATUS_OPEN_FG,
                        }}
                      >
                        {it.marketTag}
                      </span>
                    )}
                    <span
                      className="rounded-full px-2 py-0.5 text-xs font-medium"
                      style={{
                        background: d <= 3 ? "rgba(229,72,77,0.15)" : "var(--surface-2)",
                        color: d <= 3 ? ALERT_FG : "var(--dim)",
                      }}
                    >
                      {d === 0 ? "今天" : d === 1 ? "明天" : `${d}天后`}
                    </span>
                  </div>
                  <div className="num mt-0.5 text-sm text-[var(--dim)]">{it.detail}</div>
                  <SourceLink title={it.sourceTitle} url={it.sourceUrl} />
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}

// ---------- crew (scheduled-task characters in the 3D building) ----------

type FloorId = "all" | "4F" | "3F" | "2F" | "1F";

interface CrewMember {
  taskIndex: number;
  shortName: string;
  doing: string;
  color: string;
  floor: Exclude<FloorId, "all">;
  nextOverride?: string;
}
const CREW: CrewMember[] = [
  { taskIndex: -1, shortName: "gqy", doing: "老板办公室 · 看全局", color: "#ff8a2a", floor: "4F", nextOverride: "老板办公室 · 今日总览" },
  { taskIndex: -2, shortName: "性感女秘书", doing: "老板层 · 端茶倒水", color: "#ff7aa8", floor: "4F", nextOverride: "给老板倒茶" },
  { taskIndex: 1, shortName: "晨间简报", doing: "指挥大屏边 · 备晨报", color: "#ff8a2a", floor: "3F" },
  { taskIndex: 4, shortName: "BTC 利多利空", doing: "盯大屏 · 分利多利空", color: "#f0b90b", floor: "3F" },
  { taskIndex: 2, shortName: "特朗普", doing: "指挥大屏边 · 盯发言", color: "#b78bff", floor: "3F" },
  { taskIndex: 0, shortName: "美股跟踪", doing: "交易大厅 · 盯自选股", color: "#4f8ff7", floor: "2F" },
  { taskIndex: 3, shortName: "快速检查", doing: "全楼巡逻 · 大事立刻喊", color: "#2ebd85", floor: "2F" },
  { taskIndex: 6, shortName: "财库公司", doing: "金库边 · 数币", color: "#ff5a5f", floor: "2F" },
  { taskIndex: 2, shortName: "马斯克", doing: "交易大厅 · 盯 X 发言中", color: "#e8edf2", floor: "2F" },
  { taskIndex: 5, shortName: "孙宇晨", doing: "茶水间 · 等采访动态", color: "#ff8a2a", floor: "1F" },
];

function nextRun(times: string): string {
  const now = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date());
  const [nh = 0, nm = 0] = now.split(":").map(Number);
  const nowMin = nh * 60 + nm;
  const list = times.split("·").map((s) => s.trim()).filter(Boolean);
  for (const t of list) {
    const [h = 0, m = 0] = t.split(":").map(Number);
    if (h * 60 + m > nowMin) return `下一班 今天 ${t}`;
  }
  return `下一班 明天 ${list[0] ?? ""}`;
}

// ---------- detail sections below the building ----------

function QuoteCard({ q, big = false }: { q: Quote | undefined; big?: boolean }) {
  if (!q) return null;
  return (
    <div className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-semibold">{q.symbol} <span className="text-sm font-normal text-[var(--dim)]">{CN_NAME[q.symbol] ?? q.name}</span></span>
        <span className="num font-bold" style={{ color: pctColor(q.changePercent) }}>{fmtPct(q.changePercent)}</span>
      </div>
      <div className={`num mt-1 font-bold ${big ? "text-4xl" : "text-2xl"}`}>
        {currencySymbol(q.currency)}{fmtPrice(q.price, q.symbol)}
      </div>
      <div className="num mt-1 text-xs text-[var(--dim)]">
        {q.change != null && <>变动 {q.change > 0 ? "+" : ""}{fmtPrice(q.change, q.symbol)} · </>}
        高 {fmtPrice(q.high, q.symbol)} · 低 {fmtPrice(q.low, q.symbol)}
        {q.asOf && <> · 数据时间 {fmtBj(q.asOf)}（北京时间）</>}
        {q.sourceLabel && <> · 来源 {q.sourceLabel}</>}
      </div>
      {big && <div className="mt-3"><PriceChart q={q} /></div>}
    </div>
  );
}

function EtfSection({ intel, refreshing }: { intel: Intel | null; refreshing: boolean }) {
  const etf = intel?.etf;
  if (!etf) {
    return (
      <section className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
        <h3 className="font-semibold">美国现货 BTC ETF 资金流</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">{refreshing ? "刷新中…" : "暂无数据"}</p>
      </section>
    );
  }
  const net = etf.net_flow_usd_m;
  const parts = [
    etf.ibit_usd_m != null ? { name: "IBIT", value: etf.ibit_usd_m } : null,
    etf.fbtc_usd_m != null ? { name: "FBTC", value: etf.fbtc_usd_m } : null,
  ].filter((p): p is { name: string; value: number } => p != null);
  const hist = (etf.history ?? []).map((h) => ({ date: h.date.slice(5), fullDate: h.date, value: h.net_flow_usd_m }));
  return (
    <section className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">美国现货 BTC ETF 资金流</h3>
        {etf.date && <span className="num text-xs text-[var(--dim)]">{etf.date}</span>}
      </div>
      {staleSectionLabel(intel, "etf") && (
        <p className="mt-1 text-xs font-medium text-[var(--amber)]">{staleSectionLabel(intel, "etf")}</p>
      )}
      <div className="num mt-2 text-3xl font-bold" style={{ color: pctColor(net) }}>
        {net == null ? "—" : `${net >= 0 ? "净流入" : "净流出"} $${Math.abs(net).toFixed(1)}M`}
      </div>
      {parts.length > 0 && <SignedBars rows={parts} unit="M" />}
      {hist.length > 1 && (
        <div className="mt-2">
          <div className="mb-1 text-xs text-[var(--dim)]">近几日净流量（百万美元，绿流入 / 红流出）</div>
          <ResponsiveContainer width="100%" height={130}>
            <BarChart data={hist} margin={{ top: 14, right: 4, bottom: 0, left: 4 }}>
              <XAxis dataKey="date" tick={{ fontSize: 11, fill: "var(--dim)" }} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v) => [fmtSigned(v, "M"), "净流量"]} />
              <ReferenceLine y={0} stroke="var(--border)" />
              <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                {hist.map((h) => <Cell key={h.fullDate} fill={h.value >= 0 ? UP : DOWN} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      {etf.note_cn && <p className="mt-2 text-sm text-[var(--dim)]">{etf.note_cn}</p>}
      <SourceLink title={etf.source_title} url={etf.source_url} />
    </section>
  );
}

function TreasurySection({ intel, bySymbol, refreshing }: {
  intel: Intel | null; bySymbol: Map<string, Quote>; refreshing: boolean;
}) {
  const rows = TREASURY.map((s) => intel?.treasury.find((t) => t.symbol === s)).filter(
    (t): t is NonNullable<typeof t> => t != null,
  );
  const max = Math.max(1, ...rows.map((r) => r.btc_holdings ?? 0));
  return (
    <section className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
      <div className="flex items-baseline justify-between">
        <h3 className="font-semibold">BTC 财库公司</h3>
        <span className="text-xs text-[var(--dim)]">持仓为公司披露口径</span>
      </div>
      {staleSectionLabel(intel, "treasury") && (
        <p className="mt-1 text-xs font-medium text-[var(--amber)]">{staleSectionLabel(intel, "treasury")}</p>
      )}
      {rows.length === 0 && <p className="mt-2 text-sm text-[var(--dim)]">{refreshing ? "刷新中…" : "暂无数据"}</p>}
      {rows.map((t) => {
        const q = bySymbol.get(t.symbol);
        const w = t.btc_holdings != null && Number.isFinite(t.btc_holdings) ? Math.max(3, Math.sqrt(Math.max(0, t.btc_holdings) / Math.max(1, max)) * 100) : 0;
        return (
          <div key={t.symbol} className="border-t border-[var(--border)] py-3 first:border-t-0">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="num font-bold">{t.symbol}</span>
              <span>{CN_NAME[t.symbol] ?? ""}</span>
              {q && (
                <span className="num text-sm text-[var(--dim)]">
                  {currencySymbol(q.currency)}{fmtPrice(q.price, t.symbol)}{" "}
                  <span style={{ color: pctColor(q.changePercent) }}>{fmtPct(q.changePercent)}</span>
                </span>
              )}
              <span className="num ml-auto font-semibold">
                {t.btc_holdings != null ? `${t.btc_holdings.toLocaleString("en-US")} BTC` : "持仓 —"}
              </span>
            </div>
            <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-[var(--surface-2)]">
              <div className="h-full rounded-full" style={{ width: `${w}%`, background: "#f0b90b" }} />
            </div>
            <div className="num mt-1 text-xs text-[var(--dim)]">
              {t.avg_cost_usd != null && <>平均成本 ${fmtPrice(t.avg_cost_usd)} · </>}
              {t.action_date && <>披露 {t.action_date}</>}
            </div>
            {t.latest_action_cn && <p className="mt-1 text-sm text-[var(--dim)]">{t.latest_action_cn}</p>}
            <SourceLink title={t.source_title} url={t.source_url} />
          </div>
        );
      })}
      {rows.length > 1 && <p className="text-xs text-[var(--dim)]">条长按持仓平方根缩放，方便同图比较。</p>}
    </section>
  );
}

function FedSection({ intel, refreshing }: { intel: Intel | null; refreshing: boolean }) {
  const fed = intel?.fed;
  if (!fed) {
    return (
      <section className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
        <p className="text-sm text-[var(--dim)]">{refreshing ? "刷新中…" : "暂无数据"}</p>
      </section>
    );
  }
  const exps = fed.expectations ?? [];
  return (
    <section className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
      <p className="text-sm text-[var(--dim)]">现任主席：<span className="font-medium text-[var(--text)]">凯文·沃什（Kevin Warsh）</span>，2026年5月22日就任</p>
      {staleSectionLabel(intel, "fed") && (
        <p className="mt-1 text-xs font-medium text-[var(--amber)]">{staleSectionLabel(intel, "fed")}</p>
      )}
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl bg-[var(--surface-2)] p-3">
          <div className="text-xs text-[var(--dim)]">联邦基金目标利率区间</div>
          <div className="num mt-1 text-3xl font-bold">{fed.target_range ?? "—"}</div>
          {fed.last_change_cn && <div className="mt-1 text-sm text-[var(--dim)]">最近一次调整：{fed.last_change_cn}</div>}
        </div>
        <div className="rounded-xl bg-[var(--surface-2)] p-3">
          <div className="text-xs text-[var(--dim)]">下次 FOMC 会议</div>
          <div className="mt-1 text-xl font-bold">{fed.next_fomc_cn ?? "—"}</div>
          {fed.balance_sheet_cn && <div className="mt-1 text-sm text-[var(--dim)]">{fed.balance_sheet_cn}</div>}
        </div>
      </div>
      {exps.length > 0 && (
        <div className="mt-4">
          <div className="mb-2 text-sm font-medium">市场预期概率（下次会议）</div>
          {exps.map((e) => (
            <div key={`${e.label_cn}-${e.prob}`} className="mb-2 flex items-center gap-3">
              <span className="w-28 shrink-0 text-sm">{e.label_cn}</span>
              <div className="h-4 flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                <div className="h-full rounded-full" style={{ width: `${Math.min(100, Math.max(0, e.prob))}%`, background: "#ff8a2a" }} />
              </div>
              <span className="num w-14 shrink-0 text-right font-semibold">{e.prob.toFixed(1)}%</span>
            </div>
          ))}
        </div>
      )}
      {fed.expectations_cn && <p className="mt-2 text-sm text-[var(--dim)]">{fed.expectations_cn}</p>}
      {(fed.officials ?? []).length > 0 && (
        <div className="mt-4">
          <div className="mb-1 text-sm font-medium">官员近期表态</div>
          {fed.officials.map((o, i) => (
            <div key={`${o.name}-${i}`} className="border-t border-[var(--border)] py-2.5">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{o.name}</span>
                {o.date && <span className="num text-xs text-[var(--dim)]">{o.date}</span>}
              </div>
              <p className="mt-0.5 text-sm text-[var(--dim)]">{o.statement_cn}</p>
              <SourceLink title={o.source_title} url={o.source_url} />
            </div>
          ))}
        </div>
      )}
      <div className="mt-2"><SourceLink title={fed.source_title} url={fed.source_url} /></div>
    </section>
  );
}

// ---------- risk radar ----------

const RISK_ORDER = ["tightening", "dollar_yen", "oil", "ai_debt"] as const;

function RiskRadar({ intel, refreshing }: { intel: Intel | null; refreshing: boolean }) {
  const risks = [...(intel?.risks ?? [])].filter((r) => (RISK_ORDER as readonly string[]).includes(r.id)).sort(
    (a, b) => RISK_ORDER.indexOf(a.id) - RISK_ORDER.indexOf(b.id),
  );
  if (risks.length === 0) {
    return (
      <section className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
        <p className="text-sm text-[var(--dim)]">
          {refreshing ? "正在整理风险雷达（全球紧缩、美元日元、油价、AI 债务）…" : "暂无数据，点上方「刷新」整理。"}
        </p>
      </section>
    );
  }
  return (
    <div>
      <p className="pb-2 text-xs text-[var(--dim)]">
        每张卡分开写：已确认事实 / 为什么重要（推测已标注）/ 下一验证点。只汇总信息，不构成投资建议。
        {staleSectionLabel(intel, "risks") && (
          <span className="font-medium text-[var(--amber)]"> {staleSectionLabel(intel, "risks")}</span>
        )}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {risks.map((r) => (
          <section key={r.id} className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-semibold leading-snug">{r.title_cn}</h3>
              <span
                className="shrink-0 rounded-full px-2 py-0.5 text-xs font-bold"
                style={{
                  background: r.level === "高" ? "rgba(255,90,95,0.18)" : "rgba(240,185,11,0.16)",
                  color: r.level === "高" ? "#ff5a5f" : "#f0b90b",
                }}
              >
                {r.level}风险
              </span>
            </div>
            <p className="mt-2 text-sm leading-relaxed"><span className="font-medium text-[var(--soft-text)]">事实：</span>{r.fact_cn}</p>
            <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]"><span className="font-medium text-[var(--soft-text)]">为什么重要：</span>{r.impact_cn}</p>
            <p className="mt-1.5 text-sm leading-relaxed"><span className="font-medium text-[#ff8a2a]">下一验证点：</span>{r.next_cn}</p>
            <div className="mt-2"><SourceLink title={r.source_title} url={r.source_url} /></div>
          </section>
        ))}
      </div>
    </div>
  );
}

// ---------- app ----------

const FLOOR_INFO: Record<Exclude<FloorId, "all">, { title: string; desc: string; target: string }> = {
  "4F": { title: "4F · 老板层（gqy）", desc: "老板独立一层：大办公桌、总览大屏（BTC/ETH、QQQ、下一件大事倒计时、今日任务）。点老板的电脑看今日总览。", target: "watch" },
  "3F": { title: "3F · 指挥大屏", desc: "BTC/ETH 价格、恐惧贪婪指数都在大屏上；晨间简报、BTC 利多利空和特朗普在这层值班。", target: "watch" },
  "2F": { title: "2F · 交易大厅", desc: "七姐妹 + 自选股绿涨红跌一面墙，旁边是财库公司金库；美股跟踪、快速检查、财库公司和马斯克在这层。", target: "stocks" },
  "1F": { title: "1F · 美联储与数据日历", desc: "主席凯文·沃什、当前利率、下次 FOMC 和数据日历；孙宇晨在一楼盯采访动态。", target: "fed" },
};

export function App() {
  const queryClient = useQueryClient();
  const dashboard = useQuery({ queryKey: ["dashboard"], queryFn: () => api.getDashboard({}) });
  const [throttleNotice, setThrottleNotice] = useState<string | null>(null);
  const autoRetryRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (retryTimerRef.current != null) window.clearTimeout(retryTimerRef.current);
  }, []);
  const refresh = useMutation({
    mutationFn: (args: { scope: "all" | "quotes" | "intel"; manual?: boolean }) =>
      api.refreshDashboard({ scope: args.scope }),
    onError: (_err, args) => {
      // Startup auto-refresh gets up to 2 delayed retries; the error banner
      // stays visible meanwhile.
      if (!args.manual && autoRetryRef.current < 2) {
        autoRetryRef.current += 1;
        if (retryTimerRef.current != null) window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          refresh.mutate(args);
        }, 15_000);
      }
    },
    onSuccess: (result, args) => {
      autoRetryRef.current = 0;
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      if (args.manual && (result.throttled.quotes || result.throttled.intel)) {
        const { quotes: qT, intel: iT } = result.throttled;
        setThrottleNotice(
          qT && iT
            ? "刚刷新过：行情（60 秒内）和日历与资金数据（30 分钟内）都不重复刷新，已是最新。"
            : iT
              ? "行情已刷新；日历与资金数据刚刷新过，30 分钟内不重复刷新。"
              : "日历与资金数据已刷新；行情刚刷新过，60 秒内不重复刷新。",
        );
      } else if (args.manual) {
        setThrottleNotice(null);
      }
    },
  });
  const autoRef = useRef(false);
  const data = dashboard.data;
  useEffect(() => {
    if (!data || autoRef.current) return;
    autoRef.current = true;
    // Check every expected symbol individually: a missing or stale one
    // triggers a quotes refresh even if the rest are fresh.
    const EXPECTED = ["BTC", "ETH", ...MAG7, ...PICKS, "ASST", "XXI", "3350.T", "MARA"];
    const bySym = new Map(data.quotes.map((q) => [q.symbol, q]));
    const quotesStale = EXPECTED.some((sym) => {
      const q = bySym.get(sym);
      return !q || Date.now() - (Date.parse(q.updatedAt) || 0) > 30 * 60_000;
    });
    const intelAt = data.intelUpdatedAt ? Date.parse(data.intelUpdatedAt) : 0;
    const intelStale = !data.intel || !intelAt || Date.now() - intelAt > 12 * 3600_000;
    if (quotesStale && intelStale) refresh.mutate({ scope: "all" });
    else if (quotesStale) refresh.mutate({ scope: "quotes" });
    else if (intelStale) refresh.mutate({ scope: "intel" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const [floor, setFloor] = useState<FloorId>("all");
  const [zoom, setZoom] = useState(1);
  const [selected, setSelected] = useState<CrewMember | null>(null);
  const [followName, setFollowName] = useState<string | null>(null);
  const [deskName, setDeskName] = useState<string | null>(null);
  const [patrolStatus, setPatrolStatus] = useState<string | null>(null);
  // 白天 / 晚上 / 自动 theme; 自动 follows the viewer's local time (06-18 = day).
  const [themeMode, setThemeMode] = useState<"day" | "night" | "auto">(() => {
    try {
      const saved = window.localStorage.getItem("jin-rong-theme");
      return saved === "day" || saved === "night" ? saved : "auto";
    } catch { return "auto"; }
  });
  // Minute bucket: time-derived labels (next run, remaining tasks, auto
  // day/night) only change per minute, so re-render at most once a minute.
  const [minuteTick, setMinuteTick] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => {
    const t = window.setInterval(() => {
      const bucket = Math.floor(Date.now() / 60_000);
      setMinuteTick((prev) => (prev === bucket ? prev : bucket));
    }, 10_000);
    return () => window.clearInterval(t);
  }, []);
  const isDay = themeMode === "day" || (themeMode === "auto" && (() => {
    const h = new Date().getHours();
    return h >= 6 && h < 18;
  })());
  void minuteTick; // isDay (auto) re-evaluates each minute
  // 圣诞版 / 原版外观切换：默认圣诞版，原版场景完整保留、一键换回。
  const [christmas, setChristmas] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem("jin-rong-christmas");
      return saved === null ? true : saved === "1";
    } catch { return true; }
  });
  useEffect(() => {
    try { window.localStorage.setItem("jin-rong-christmas", christmas ? "1" : "0"); } catch { /* private mode */ }
  }, [christmas]);
  useEffect(() => {
    document.documentElement.dataset.theme = isDay ? "light" : "dark";
    try { window.localStorage.setItem("jin-rong-theme", themeMode); } catch { /* private mode */ }
  }, [isDay, themeMode]);

  const quotes = data?.quotes ?? [];
  const bySymbol = useMemo(() => new Map(quotes.map((q) => [q.symbol, q])), [quotes]);
  const intel = data?.intel ?? null;
  const refreshing = refresh.isPending;
  const quotesUpdated = quotes.length
    ? fmtBj(new Date(Math.max(...quotes.map((q) => Date.parse(q.updatedAt) || 0))).toISOString())
    : null;

  const focusFloor = useCallback((f: FloorId) => {
    setFloor(f);
    setZoom(1);
  }, []);
  const scrollTo = useCallback((id: string) =>
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), []);
  const handleSelect = useCallback((id: string, mode?: "follow" | "desk") => {
    if (id === "__elevator" || id === "__none") { setSelected(null); setFollowName(null); setDeskName(null); focusFloor("all"); return; }
    const c = CREW.find((m) => m.shortName === id);
    if (!c) return;
    setSelected(c);
    focusFloor(c.floor);
    if (mode === "follow") { setFollowName(c.shortName); setDeskName(null); }
    else { setDeskName(c.shortName); setFollowName(null); } // smooth focus on workstation
  }, [focusFloor]);

  const toolBtn = (active: boolean) =>
    `shrink-0 whitespace-nowrap rounded-lg px-1.5 py-1.5 text-[13px] font-medium border ${
      active
        ? "bg-[#ff8a2a] text-[#1a0e00] border-[#ff8a2a]"
        : "bg-[var(--surface)] text-[var(--soft-text)] border-[var(--panel-border)]"
    }`;

  const crew3d: Crew3DInput[] = useMemo(() => CREW.map((c) => {
    const task = TASKS[c.taskIndex];
    return {
      id: c.shortName,
      name: c.shortName,
      doing: c.shortName === "快速检查" && patrolStatus ? patrolStatus : c.doing,
      next: c.shortName === "快速检查" && patrolStatus ? `·${patrolStatus}` : c.nextOverride ?? (task ? nextRun(task.times) : ""),
      color: c.color,
      floor: c.floor,
      expanded: selected?.shortName === c.shortName,
      dimmed: floor !== "all" && floor !== c.floor,
      selected: selected?.shortName === c.shortName,
      follow: followName === c.shortName,
      focusDesk: deskName === c.shortName,
    };
    // minuteTick: next-run labels roll over each minute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [patrolStatus, selected, floor, followName, deskName, minuteTick]);
  const fg = intel?.fear_greed;
  const fgLabelCn = fg?.label
    ? ({ "Extreme Fear": "极度恐惧", Fear: "恐惧", Neutral: "中性", Greed: "贪婪", "Extreme Greed": "极度贪婪" } as Record<string, string>)[fg.label] ?? fg.label
    : "";
  const { screenData, nextEventLine, tasksLine } = useMemo(() => {
    const btcQ = bySymbol.get("BTC");
    const ethQ = bySymbol.get("ETH");
    const qqqQ = bySymbol.get("QQQ");
    const todayBj = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
    const nextEvent = CURATED_CAL.find((c) => c.date >= todayBj);
    const nextEventDays = nextEvent
      ? Math.round((Date.parse(`${nextEvent.date}T00:00:00Z`) - Date.parse(`${todayBj}T00:00:00Z`)) / 86400_000)
      : null;
    const nextEventLine = nextEvent
      ? `下一件大事：${nextEvent.date.slice(5).replace("-", "月")}日 ${nextEvent.title.slice(0, 16)}${nextEventDays != null ? `（${nextEventDays === 0 ? "今天" : nextEventDays === 1 ? "明天" : `${nextEventDays}天后`}）` : ""}`
      : "下一件大事：见数据日历";
    const nowBjMin = (() => {
      const t = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
      const [h = 0, m = 0] = t.split(":").map(Number);
      return h * 60 + m;
    })();
    const remainingToday = TASKS.flatMap((t) => t.times.split("·").map((x) => x.trim()))
      .filter((t) => { const [h = 0, m = 0] = t.split(":").map(Number); return h * 60 + m > nowBjMin; })
      .sort();
    const tasksLine = remainingToday.length
      ? `今日任务：还剩 ${remainingToday.length} 个时间点 · 下一班 ${remainingToday[0]}`
      : "今日任务：已全部跑完";
    const screenData: ScreenData = {
      btcPrice: btcQ?.price != null ? `$${fmtPrice(btcQ.price, "BTC")}` : "—",
      btcPct: fmtPct(btcQ?.changePercent),
      btcUp: (btcQ?.changePercent ?? 0) >= 0,
      spark: (btcQ?.history ?? []).map((p) => p.close),
      ethLine: `ETH ${ethQ?.price != null ? `$${fmtPrice(ethQ.price)}` : "—"} ${fmtPct(ethQ?.changePercent)}`,
      fgLine: `恐惧贪婪 ${fg?.value != null ? Math.round(fg.value) : "—"}${fgLabelCn ? ` · ${fgLabelCn}` : ""}`,
      tiles: [...MAG7, ...PICKS].map((sym) => ({
        symbol: sym,
        pct: bySymbol.get(sym)?.changePercent ?? null,
        pctText: fmtPct(bySymbol.get(sym)?.changePercent),
      })),
      vaultLine: (() => {
        const hold = intel?.treasury.find((t) => t.symbol === "MSTR")?.btc_holdings;
        return hold != null ? `MSTR ${(hold / 10000).toFixed(2)}万 BTC` : "持仓见下方";
      })(),
      fedRate: intel?.fed?.target_range ?? "—",
      fedLine: intel?.fed?.next_fomc_cn
        ? `下次 FOMC：${intel.fed.next_fomc_cn.replace(/（[^）]*）/g, "")}`
        : "",
      calendarLine: intel?.econ[0] ? `下一个：${intel.econ[0].name_cn.slice(0, 10)}` : "",
      qqqLine: `QQQ ${qqqQ?.price != null ? `$${fmtPrice(qqqQ.price)}` : "—"} ${fmtPct(qqqQ?.changePercent)}`,
      nextEventLine,
      sourceLine: btcQ?.sourceLabel ? `来源 ${btcQ.sourceLabel}` : "",
      tasksLine,
    };
    return { screenData, nextEventLine, tasksLine };
    // minuteTick: next-event countdown / remaining-tasks lines roll per minute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bySymbol, intel, minuteTick]);

  // Per-character latest-data lines for the detail panel (facts only).
  const detailFor = (c: CrewMember): { lines: string[]; target: string; targetLabel: string } => {
    const btc = bySymbol.get("BTC");
    const eth = bySymbol.get("ETH");
    const etf = intel?.etf;
    const etfLine = etf?.net_flow_usd_m != null
      ? `BTC ETF ${etf.date ?? ""} ${etf.net_flow_usd_m >= 0 ? "净流入" : "净流出"} $${Math.abs(etf.net_flow_usd_m).toFixed(1)}M`
      : "BTC ETF 资金流：暂无数据";
    const fgLine = `恐惧贪婪指数 ${fg?.value != null ? Math.round(fg.value) : "—"}${fgLabelCn ? `（${fgLabelCn}）` : ""}`;
    const btcLine = `BTC ${btc?.price != null ? `$${fmtPrice(btc.price, "BTC")}` : "—"} ${fmtPct(btc?.changePercent)}`;
    const ethLine = `ETH ${eth?.price != null ? `$${fmtPrice(eth.price)}` : "—"} ${fmtPct(eth?.changePercent)}`;
    switch (c.shortName) {
      case "gqy":
        return { lines: [btcLine, ethLine, screenData.qqqLine, fgLine, etfLine, nextEventLine, tasksLine], target: "watch", targetLabel: "看盯盘看板 ↓" };
      case "晨间简报":
        return { lines: [btcLine, ethLine, fgLine, nextEventLine], target: "watch", targetLabel: "看盯盘看板 ↓" };
      case "BTC 利多利空":
        return { lines: [btcLine, etfLine, fgLine], target: "watch", targetLabel: "看盯盘看板 ↓" };
      case "特朗普":
        return { lines: ["盯：演讲与社交媒体发言", "重要发言会立刻发你，不等固定时间；晚间有全天汇总。"], target: "tasks", targetLabel: "看全部预定任务 ↓" };
      case "马斯克":
        return { lines: ["盯：X 帖子（特斯拉 / SpaceX 相关优先）", "重要帖子会立刻发你，不等固定时间；晚间有全天汇总。"], target: "tasks", targetLabel: "看全部预定任务 ↓" };
      case "美股跟踪": {
        const movers = [...MAG7, ...PICKS]
          .map((sym) => bySymbol.get(sym))
          .filter((q): q is Quote => q != null && q.changePercent != null)
          .sort((a, b) => Math.abs(b.changePercent ?? 0) - Math.abs(a.changePercent ?? 0))
          .slice(0, 3)
          .map((q) => `${q.symbol} ${fmtPct(q.changePercent)}`);
        return { lines: [movers.length ? `自选股异动最大：${movers.join(" · ")}` : "自选股行情加载中", screenData.qqqLine], target: "stocks", targetLabel: "看美股自选 ↓" };
      }
      case "快速检查":
        return { lines: [btcLine, nextEventLine, "扫描全部关注领域，重大消息立刻喊。"], target: "watch", targetLabel: "看盯盘看板 ↓" };
      case "财库公司": {
        const rows = (intel?.treasury ?? [])
          .filter((t) => t.btc_holdings != null)
          .sort((a, b) => (b.btc_holdings ?? 0) - (a.btc_holdings ?? 0))
          .slice(0, 3)
          .map((t) => `${t.symbol} ${t.btc_holdings?.toLocaleString("en-US")} BTC`);
        const latest = (intel?.treasury ?? []).find((t) => t.latest_action_cn)?.latest_action_cn;
        return { lines: [rows.length ? `持仓前三：${rows.join(" · ")}` : "持仓数据加载中", ...(latest ? [`最新披露：${latest}`] : [])], target: "stocks", targetLabel: "看财库公司持仓 ↓" };
      }
      case "性感女秘书":
        return { lines: ["gqy 的性感女秘书，陪他在老板层办公", "时不时端茶到老板桌前，累了在休息床小憩。"], target: "watch", targetLabel: "看盯盘看板 ↓" };
      case "孙宇晨":
        return { lines: ["盯：博主/播客采访他对 BTC 未来的看法", "无新动态静默，有采访立刻发你。"], target: "tasks", targetLabel: "看全部预定任务 ↓" };
      default:
        return { lines: [], target: "tasks", targetLabel: "看全部预定任务 ↓" };
    }
  };

  return (
    <main className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <div className="mx-auto max-w-5xl px-3 pb-10 sm:px-5">
        {/* nav */}
        <nav className="sticky top-0 z-30 -mx-3 flex items-center gap-0.5 bg-[var(--nav-bg)] px-3 py-2.5 backdrop-blur sm:-mx-5 sm:px-5">
          {([["大楼", "building"], ["盯盘", "watch"], ["美股", "stocks"], ["美联储", "fed"], ["风险", "risk"], ["日历", "calendar"], ["任务", "tasks"]] as const).map(
            ([label, id]) => (
              <button key={id} onClick={() => scrollTo(id)} className={toolBtn(false)}>{label}</button>
            ),
          )}
          <button
            onClick={() => refresh.mutate({ scope: "all", manual: true })}
            disabled={refreshing}
            className="ml-auto shrink-0 whitespace-nowrap rounded-lg bg-[#ff8a2a] px-2 py-1.5 text-[13px] font-semibold text-[#1a0e00] disabled:opacity-50"
          >
            {refreshing ? "刷新中…" : "刷新"}
          </button>
        </nav>
        <p className="num pt-1 text-xs text-[var(--dim)]">
          {quotesUpdated ? `行情更新于 ${quotesUpdated}（北京时间）` : "行情加载中…"}
          {data?.intelUpdatedAt && ` · 日历与资金数据更新于 ${fmtBj(data.intelUpdatedAt)}`}
          {data?.intelUpdatedAt &&
            Date.now() - Date.parse(data.intelUpdatedAt) > 12 * 3600_000 && (
              <span className="font-semibold text-[var(--amber)]">
                {" · 数据较旧（超过 12 小时）"}
                {refreshing ? "，正在自动刷新…" : ""}
              </span>
            )}
          {" · 拖动大楼可旋转 · 点气泡/人物跟随 · 点桌子聚焦工位 · 点空白处解除"}
        </p>
        {throttleNotice && (
          <p className="mt-1 text-sm text-[var(--amber)]">{throttleNotice}</p>
        )}
        {intel?.partial_failed && intel.partial_failed.length > 0 && (
          <p className="mt-1 text-sm text-[var(--amber)]">
            上次刷新部分栏目失败（{intel.partial_failed.join("、")}），已保留旧数据。
          </p>
        )}
        {refresh.isError && (
          <p className="mt-1 text-sm text-[var(--down)]">刷新失败，页面仍显示上次数据，可再点一次刷新。</p>
        )}

        {/* ===== building hero ===== */}
        <section id="building" className="scroll-mt-16 pt-2">
          {/* control rail sits OUTSIDE the building canvas, in the left margin */}
          <div className="flex items-center gap-2">
          <div className="flex shrink-0 flex-col items-center gap-1 rounded-2xl border border-[var(--rail-border)] bg-[var(--rail-bg)] px-1 py-1.5 shadow-[0_8px_32px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.35)] backdrop-blur-md">
            {([["整栋", "all"], ["4F", "4F"], ["3F", "3F"], ["2F", "2F"], ["1F", "1F"]] as const).map(([label, f]) => (
              <button
                key={f}
                aria-label={f === "4F" ? "4F 老板层" : label}
                className={`min-h-0 w-10 rounded-xl px-0 py-1 text-[11px] font-semibold leading-tight transition ${
                  floor === f
                    ? "bg-[#ff8a2a]/90 text-[#1a0e00] shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]"
                    : "bg-[var(--rail-chip)] text-[var(--rail-text)] hover:opacity-80"
                }`}
                onClick={() => {
                  if (f === "all") { setSelected(null); setFollowName(null); setDeskName(null); }
                  focusFloor(f);
                }}
              >{label}</button>
            ))}
            <span className="my-0.5 h-px w-7 bg-[var(--rail-border)]" />
            <span className="text-[11px] font-semibold text-[var(--rail-text)]">＋</span>
            <input
              aria-label="缩放"
              type="range"
              min={60}
              max={200}
              step={2}
              value={Math.round(zoom * 100)}
              onChange={(e) => setZoom(Number(e.target.value) / 100)}
              className="h-16 w-5 cursor-pointer accent-[#ff8a2a] [writing-mode:vertical-lr] [direction:rtl]"
            />
            <span className="text-[11px] font-semibold text-[var(--rail-text)]">－</span>
            <span className="num text-[10px] font-medium text-[var(--rail-text)]">{Math.round(zoom * 100)}%</span>
            <span className="my-0.5 h-px w-7 bg-[var(--rail-border)]" />
            {([["白天", "day"], ["晚上", "night"], ["自动", "auto"]] as const).map(([label, m]) => (
              <button
                key={m}
                aria-label={`主题${label}`}
                aria-pressed={themeMode === m}
                className={`min-h-0 w-10 rounded-xl px-0 py-1 text-[11px] font-semibold leading-tight transition ${
                  themeMode === m
                    ? "bg-[#ff8a2a]/90 text-[#1a0e00] shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]"
                    : "bg-[var(--rail-chip)] text-[var(--rail-text)] hover:opacity-80"
                }`}
                onClick={() => setThemeMode(m)}
              >{label}</button>
            ))}
          </div>
          <div className="relative aspect-square min-w-0 flex-1 overflow-hidden rounded-2xl border border-[var(--panel-border)] bg-[var(--sky)] shadow-[0_18px_50px_rgba(0,0,0,0.55)] sm:aspect-[800/620]">
            <div className="absolute left-2 top-2 z-30 flex items-center gap-0.5 rounded-full border border-[var(--rail-border)] bg-[var(--rail-bg)] p-0.5 shadow-[0_8px_32px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.35)] backdrop-blur-md" role="group" aria-label="大楼外观">
              {([["圣诞版", true], ["原版", false]] as const).map(([label, v]) => (
                <button
                  key={label}
                  aria-label={`${label}外观`}
                  aria-pressed={christmas === v}
                  className={`min-h-0 rounded-full px-2.5 py-1 text-[11px] font-semibold leading-tight transition ${
                    christmas === v
                      ? "bg-[#c0392b]/95 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]"
                      : "bg-transparent text-[var(--rail-text)] hover:opacity-80"
                  }`}
                  onClick={() => setChristmas(v)}
                >{label}</button>
              ))}
            </div>
            <Building3D
              day={isDay}
              christmas={christmas}
              crew={crew3d}
              screen={screenData}
              floor={floor}
              zoom={zoom}
              onPatrolStatus={setPatrolStatus}
              onSelect={handleSelect}
            />
          </div>
          </div>

          {/* selection / floor detail panel */}
          <div className="mt-3 rounded-[var(--radius)] border border-[var(--panel-border)] bg-[var(--surface)] p-4">
            {selected ? (() => {
              const task = TASKS[selected.taskIndex];
              const detail = detailFor(selected);
              const isBoss = selected.shortName === "gqy";
              return (
              <>
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: selected.color }} />
                  <span className="text-base font-bold">{isBoss ? "gqy · 老板办公室（今日总览）" : task?.name ?? `${selected.shortName} · 老板层`}</span>
                  <span className="num text-sm text-[var(--dim)]">
                    {isBoss ? tasksLine : task ? `${task.times} · ${nextRun(task.times)}` : "4F 老板层"}
                  </span>
                  {!isBoss && (
                    <span className="text-xs font-medium" style={{ color: RULE_COLOR[task?.ruleKind ?? "silent"] }}>
                      {task?.rule}
                    </span>
                  )}
                  <button aria-label="关闭详情" onClick={() => { setSelected(null); setFollowName(null); setDeskName(null); }}
                    className="ml-auto rounded-lg border border-[var(--panel-border)] px-2 py-0.5 text-sm text-[var(--soft-text)]">
                    关闭 ✕
                  </button>
                </div>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  {selected.doing}{task ? `。盯的是：${task.covers}` : "。整栋楼都在替你盯盘，有大事立刻报。"}
                </p>
                {detail.lines.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {detail.lines.map((line) => (
                      <li key={line} className="num text-sm text-[var(--soft-text)]">· {line}</li>
                    ))}
                  </ul>
                )}
                <button onClick={() => scrollTo(detail.target)} className="mt-2 text-sm font-medium text-[#ff8a2a] underline underline-offset-2">
                  {detail.targetLabel}
                </button>
              </>
              );
            })() : floor !== "all" ? (
              <>
                <div className="text-base font-bold">{FLOOR_INFO[floor].title}</div>
                <p className="mt-1 text-sm text-[var(--dim)]">{FLOOR_INFO[floor].desc}</p>
                <button onClick={() => scrollTo(FLOOR_INFO[floor].target)} className="mt-2 text-sm font-medium text-[#ff8a2a] underline underline-offset-2">
                  看这层的数据 ↓
                </button>
              </>
            ) : (
              <>
                <div className="text-base font-bold">整栋楼都在替你盯盘</div>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  4F 是老板 gqy 的独立一层，3F 指挥大屏看 BTC/ETH 与情绪，2F 交易大厅看美股自选和财库金库，1F 是美联储与数据日历。
                  每位小人都有自己的工位，会坐下敲电脑、起身在本层走动；只有快速检查小人乘右侧玻璃电梯巡查 1–3 层；点任意工位、电脑或气泡看详情。
                </p>
              </>
            )}
          </div>
        </section>

        {dashboard.isPending && <p className="pt-8 text-sm text-[var(--dim)]">加载数据中…</p>}
        {dashboard.isError && (
          <p className="pt-8 text-sm text-[var(--down)]">数据加载失败，点上方「刷新」重试。</p>
        )}

        {/* ===== 盯盘 ===== */}
        <SectionTitle id="watch" extra={quotesUpdated ? `更新于 ${quotesUpdated}` : undefined}>盯盘看板</SectionTitle>
        <div className="grid gap-3 sm:grid-cols-2">
          <QuoteCard q={bySymbol.get("BTC")} big />
          <div className="grid gap-3">
            <QuoteCard q={bySymbol.get("ETH")} />
            <section className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
              <h3 className="font-semibold">恐惧贪婪指数</h3>
              {intel?.fear_greed?.value != null ? (
                <>
                  <FearGauge value={Math.round(intel.fear_greed.value)} label={intel.fear_greed.label} />
                  <div className="num mt-1 text-center text-xs text-[var(--dim)]">
                    {intel.fear_greed.updated
                      ? /^\d{4}-\d{2}-\d{2}$/.test(intel.fear_greed.updated)
                        ? `更新于 ${intel.fear_greed.updated}`
                        : `更新于 ${fmtBj(intel.fear_greed.updated)}（北京时间）`
                      : ""}
                  </div>
                  {staleSectionLabel(intel, "fear_greed") && (
                    <div className="mt-1 text-center text-xs font-medium text-[var(--amber)]">
                      {staleSectionLabel(intel, "fear_greed")}
                    </div>
                  )}
                  <div className="text-center">
                    <SourceLink title={intel.fear_greed.source_title} url={intel.fear_greed.source_url} />
                  </div>
                </>
              ) : (
                <p className="mt-1 text-sm text-[var(--dim)]">{refreshing ? "刷新中…" : "暂无数据"}</p>
              )}
            </section>
          </div>
        </div>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <EtfSection intel={intel} refreshing={refreshing} />
          <MarketStrip intel={intel} />
        </div>

        {/* ===== 美股 ===== */}
        <SectionTitle id="stocks" extra="绿涨红跌">美股自选</SectionTitle>
        <h3 className="pb-2 text-sm font-medium text-[var(--dim)]">七姐妹</h3>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          {MAG7.map((s) => <HeatTile key={s} q={bySymbol.get(s)} />)}
        </div>
        <h3 className="pt-4 pb-2 text-sm font-medium text-[var(--dim)]">自选</h3>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {PICKS.map((s) => <HeatTile key={s} q={bySymbol.get(s)} />)}
        </div>
        <p className="num mt-2 text-xs text-[var(--dim)]">
          价格为最新可用价（含盘后），涨跌为当日变动，迷你线为近 20 日收盘。
          {quotesUpdated && ` 数据更新于 ${quotesUpdated}（北京时间）。`}
        </p>
        <div className="mt-3">
          <TreasurySection intel={intel} bySymbol={bySymbol} refreshing={refreshing} />
        </div>

        {/* ===== 美联储 ===== */}
        <SectionTitle id="fed" extra={data?.intelUpdatedAt ? `更新于 ${fmtBj(data.intelUpdatedAt)}` : undefined}>美联储</SectionTitle>
        <FedSection intel={intel} refreshing={refreshing} />

        {/* ===== 风险雷达 ===== */}
        <SectionTitle id="risk" extra={data?.intelUpdatedAt ? `更新于 ${fmtBj(data.intelUpdatedAt)}` : undefined}>风险雷达 · 值得关注</SectionTitle>
        <RiskRadar intel={intel} refreshing={refreshing} />

        {/* ===== 日历 ===== */}
        <SectionTitle id="calendar" extra={data?.intelUpdatedAt ? `更新于 ${fmtBj(data.intelUpdatedAt)}` : undefined}>数据日历</SectionTitle>
        <CalendarTimeline intel={intel} refreshing={refreshing} />

        {/* ===== 任务 ===== */}
        <SectionTitle id="tasks" extra="北京时间">我的预定任务</SectionTitle>
        <TaskList />
        <p className="mt-4 text-xs text-[var(--dim)]">
          数据来自行情源与公开报道，时间与来源均已标注；本页只汇总事实，不提供投资建议。
        </p>
      </div>
    </main>
  );
}
