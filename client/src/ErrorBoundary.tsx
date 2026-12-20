import { Component } from "react";
import type { ReactNode } from "react";

/** Last-resort boundary: a render error (e.g. malformed cached data) shows a
 *  recoverable fallback instead of a blank page. */
export class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error): void {
    console.error("[ErrorBoundary]", error);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div
        role="alert"
        style={{
          padding: "32px 20px",
          textAlign: "center",
          color: "var(--text, #eaf1ff)",
          fontFamily: '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
        }}
      >
        <p style={{ fontSize: 16, fontWeight: 600 }}>页面出错了</p>
        <p style={{ fontSize: 13, opacity: 0.75, marginTop: 8 }}>
          可能是数据格式异常。重试一次，或重新打开这个空间。
        </p>
        <button
          type="button"
          onClick={() => this.setState({ error: null })}
          style={{
            marginTop: 16,
            padding: "8px 20px",
            borderRadius: 999,
            border: "none",
            background: "var(--accent, #ff8a2a)",
            color: "var(--on-accent, #1a0e00)",
            fontSize: 14,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          重试
        </button>
      </div>
    );
  }
}
