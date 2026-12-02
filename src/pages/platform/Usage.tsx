import { CreditCard } from "lucide-react";
import { usePlatform } from "./context";
import { time } from "./api";
import { Badge } from "./ui";

export default function Usage() {
  const { overview } = usePlatform();
  const calls = overview.inferenceUsage || [];
  const canUseExternal = overview.models.some((model) => model.external && model.connected);
  const total = (key: "input" | "output") =>
    calls.reduce((n, c) => n + (c.tokens?.[key] || 0), 0).toLocaleString();
  return (
    <>
      <div className="ep-section-title">
        <div>
          <h2>模型用量</h2>
          <p>查看每次对话的模型、处理状态与 Token 用量。</p>
        </div>
      </div>
      <div className="ep-wallet-grid">
        <div className="ep-metric">
          <span>模型调用</span>
          <strong>{calls.length}</strong>
        </div>
        <div className="ep-metric">
          <span>已记录输入 Token</span>
          <strong>{total("input")}</strong>
        </div>
        <div className="ep-metric">
          <span>已记录输出 Token</span>
          <strong>{total("output")}</strong>
        </div>
      </div>
      <div className="ep-setting-row">
        <div>
          <h3>
            <CreditCard size={17} /> 充值与结算
          </h3>
          <p>
            充值与平台结算待开放。用量取自已记录的模型调用，账号记忆检索不产生模型 Token 费用。
          </p>
        </div>
        <button disabled>充值 · 待开放</button>
      </div>
      <div className="ep-panel">
        <h3>调用明细</h3>
        {calls.length ? (
          <div className="ep-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>范围 / 模型</th>
                  <th>输入 / 缓存 / 输出 Token</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {calls.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <strong>
                        {c.projectId
                          ? overview.projects.find((p) => p.id === c.projectId)
                              ?.name || "项目对话"
                          : "账号对话"}
                      </strong>
                      <small>
                        {c.modelName} · {time(c.at)}
                      </small>
                      <small>{c.actualModel || c.gateway}</small>
                    </td>
                    <td>
                      {c.tokens?.input?.toLocaleString() ?? "—"} /{" "}
                      {c.tokens?.cached?.toLocaleString() ?? "—"} /{" "}
                      {c.tokens?.output?.toLocaleString() ?? "—"}
                    </td>
                    <td>
                      <Badge status={c.status} />
                      {c.error && <small>{c.error}</small>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>
            {overview.role === "finance" ? "暂无模型调用记录。"
              : canUseExternal ? "暂无模型调用记录。使用已授权的模型后可在这里查看用量。"
                : "暂无模型调用记录。当前账号记忆检索不产生模型 Token 用量。"}
          </p>
        )}
        <p className="ep-footnote">
          「—」表示供应商未返回该字段，汇总仅包含已返回的用量。缓存包含在输入总量内；最终费用以供应商账单为准。
        </p>
      </div>
    </>
  );
}
