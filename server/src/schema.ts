import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const quotes = sqliteTable("quotes", {
  symbol: text("symbol").primaryKey(),
  name: text("name").notNull(),
  price: real("price"),
  change: real("change"),
  changePercent: real("change_percent"),
  high: real("high"),
  low: real("low"),
  currency: text("currency"),
  marketStatus: text("market_status"),
  asOf: text("as_of"),
  sourceUrl: text("source_url"),
  sourceLabel: text("source_label"),
  historyJson: text("history_json"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const intel = sqliteTable("intel", {
  id: integer("id").primaryKey(),
  payloadJson: text("payload_json").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});
