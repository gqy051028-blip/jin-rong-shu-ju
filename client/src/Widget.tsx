import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { widgetId } from "./spaceTarget";
import { Glance, WidgetFrame } from "./widget-kit";

export function Widget() {
  const dashboard = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api.getDashboard({}),
  });
  const quotes = dashboard.data?.quotes ?? [];
  const bySymbol = new Map(quotes.map((q) => [q.symbol, q]));
  const btc = bySymbol.get("BTC");
  const pct = (v: number | null | undefined) =>
    v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
  const rows = ["ETH", "QQQ", "NVDA", "MSTR"].flatMap((s) => {
    const q = bySymbol.get(s);
    if (!q || q.price == null) return [];
    return [{
      id: s,
      title: `${s}  $${q.price.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
      detail: pct(q.changePercent),
    }];
  });
  return (
    <WidgetFrame surface>
      <div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
        <Glance
          label="BTC 比特币"
          value={btc?.price != null ? `$${btc.price.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "—"}
          caption={btc ? `${pct(btc.changePercent)}${btc.sourceLabel ? ` · ${btc.sourceLabel.replace(/（.*）/,"")}` : ""}` : "暂无数据，打开空间刷新"}
          rows={rows}
        />
      </div>
    </WidgetFrame>
  );
}
