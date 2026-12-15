import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useState } from 'react';
import type { QueryTrace } from '../types.ts';

interface ObservableTracePanelProps {
  trace: QueryTrace;
  finalSql: string;
  defaultOpen?: boolean;
}

export default function ObservableTracePanel({
  trace,
  finalSql,
  defaultOpen = false,
}: ObservableTracePanelProps) {
  const [isOpen, setIsOpen] = useState(
    defaultOpen || trace.selfCorrectionCount > 0 || trace.securityStatus === 'blocked'
  );
  const [copied, setCopied] = useState(false);

  const handleCopySql = async () => {
    if (!finalSql) return;
    try {
      await navigator.clipboard.writeText(finalSql);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // 浏览器不允许写剪贴板时静默失败，不影响查看 SQL
    }
  };

  return (
    <div className="border border-[#E2E8F0] rounded-lg bg-white overflow-hidden">
      <div className="flex items-center gap-2 pr-3 hover:bg-[#F8FAFC] transition-colors">
        <button
          type="button"
          onClick={() => setIsOpen((v) => !v)}
          aria-expanded={isOpen}
          className="flex-1 min-w-0 px-4 py-3 text-left cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            {trace.securityStatus === 'passed' ? (
              <ShieldCheck className="w-4 h-4 text-[#16A34A] shrink-0" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-[#DC2626] shrink-0" />
            )}
            <span className="text-sm font-medium text-[#0F172A] whitespace-nowrap">
              全链路追踪
            </span>
            <span className="text-xs text-[#64748B] truncate">
              命中 {trace.retrieval.recalledTerms.length} 个术语 ·{' '}
              {trace.retrieval.recalledExamples.length} 条标准示例 · 尝试{' '}
              {trace.attempts.length} 次
              {trace.selfCorrectionCount > 0
                ? `（含 ${trace.selfCorrectionCount} 次有效自愈）`
                : ''}
            </span>
            {trace.securityStatus === 'blocked' && (
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#FEF2F2] text-[#B91C1C] border border-[#FECACA] whitespace-nowrap">
                {trace.blockReason === 'sql_guard' ? 'AST 安全网关拦截' : '模型安全拒答'}
              </span>
            )}
          </div>
        </button>
        <div className="flex items-center gap-2 shrink-0">
          {finalSql && (
            <button
              type="button"
              onClick={handleCopySql}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#475569] hover:text-[#0F172A] bg-white border border-[#E2E8F0] rounded-md whitespace-nowrap cursor-pointer"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-[#16A34A]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copied ? '已复制 SQL' : '复制 SQL'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsOpen((v) => !v)}
            aria-label={isOpen ? '收起详情' : '展开详情'}
            aria-expanded={isOpen}
            className="inline-flex items-center justify-center p-1 text-[#64748B] cursor-pointer"
          >
            {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {isOpen && (
        <div className="border-t border-[#E2E8F0] p-4 space-y-4">
          {trace.reasoning && (
            <div className="text-xs leading-relaxed text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] rounded-md p-3">
              <span className="font-semibold text-[#0F172A]">推理口径说明：</span>
              {trace.reasoning}
            </div>
          )}

          <div className="space-y-3">
            {trace.attempts.map((att) => (
              <div key={att.attempt} className="border border-[#E2E8F0] rounded-md overflow-hidden">
                <div className="px-3.5 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 font-medium text-[#0F172A]">
                    <Code2 className="w-3.5 h-3.5 text-[#64748B]" />
                    <span>
                      第 {att.attempt} 次生成{att.attempt > 1 ? '（自愈重试）' : ''}
                    </span>
                    <span aria-hidden="true" className="text-[#CBD5E1]">
                      ·
                    </span>
                    <span className="font-mono text-[#64748B] tabular-nums">{att.durationMs} ms</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {!att.astPassed ? (
                      <span className="inline-flex items-center gap-1 text-[#DC2626] font-medium">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        {!att.sql && trace.blockReason === 'model_refusal'
                          ? '模型安全拒答'
                          : '安全/语法拦截'}
                      </span>
                    ) : att.executionSuccess ? (
                      <span className="inline-flex items-center gap-1 text-[#16A34A] font-medium">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        校验与执行成功
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[#D97706] font-medium">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        执行报错，已触发自动修复
                      </span>
                    )}
                  </div>
                </div>
                {att.sql && (
                  <pre className="p-3.5 text-xs font-mono text-[#0F172A] bg-white overflow-x-auto leading-relaxed">
                    {att.sql}
                  </pre>
                )}
                {(att.errorMessage || att.astMessage) && (
                  <div
                    className={`px-3.5 py-2 text-xs border-t border-[#E2E8F0] ${
                      att.executionSuccess
                        ? 'text-[#15803D] bg-[#F0FDF4]'
                        : att.astPassed
                          ? 'text-[#B45309] bg-[#FFFBEB]'
                          : 'text-[#B91C1C] bg-[#FEF2F2]'
                    }`}
                  >
                    {att.errorMessage ? att.errorMessage : att.astMessage}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* 召回明细默认折叠，保留可追溯能力但不占主要视线 */}
          <details className="border border-[#E2E8F0] rounded-md overflow-hidden">
            <summary className="px-3.5 py-2 bg-[#F8FAFC] text-xs font-medium text-[#475569] cursor-pointer select-none">
              召回明细：术语 {trace.retrieval.recalledTerms.length} · 示例{' '}
              {trace.retrieval.recalledExamples.length} · 表 {trace.retrieval.matchedTables.length}
            </summary>
            <div className="p-3.5 space-y-4 text-xs">
              <div className="space-y-1.5">
                <div className="font-semibold text-[#0F172A]">业务术语</div>
                {trace.retrieval.recalledTerms.length === 0 ? (
                  <p className="text-[#64748B]">未命中特定术语</p>
                ) : (
                  <ul className="space-y-2">
                    {trace.retrieval.recalledTerms.map((term) => (
                      <li key={term.id}>
                        <span className="font-medium text-[#0F172A]">{term.term}</span>
                        <span className="text-[#94A3B8]">（权重 {term.score}）</span>
                        <pre className="mt-0.5 whitespace-pre-wrap break-words font-mono text-[#334155]">
                          {term.sqlFormula}
                        </pre>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="font-semibold text-[#0F172A]">标准 SQL 示例</div>
                {trace.retrieval.recalledExamples.length === 0 ? (
                  <p className="text-[#64748B]">未命中相似的标准 SQL 示例</p>
                ) : (
                  <ul className="space-y-2">
                    {trace.retrieval.recalledExamples.map((ex) => (
                      <li key={ex.id}>
                        <div className="flex items-start justify-between gap-3">
                          <span className="font-medium text-[#0F172A]">{ex.question}</span>
                          <span className="font-mono text-[#94A3B8] shrink-0">相似度 {ex.score}</span>
                        </div>
                        <pre className="mt-0.5 whitespace-pre-wrap break-words font-mono text-[#334155]">
                          {ex.sql}
                        </pre>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="font-semibold text-[#0F172A]">表召回排序</div>
                {trace.retrieval.matchedTables.length === 0 ? (
                  <p className="text-[#64748B]">无表召回信息（固定查询直接执行预置 SQL）</p>
                ) : (
                  <ul className="space-y-1.5">
                    {trace.retrieval.matchedTables.map((table) => (
                      <li key={table.name} className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <span className="font-mono font-medium text-[#0F172A]">{table.name}</span>
                          {table.comment && (
                            <span className="text-[#64748B]"> · {table.comment}</span>
                          )}
                        </div>
                        <span className="text-[#94A3B8] shrink-0">{table.reason}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </details>
        </div>
      )}
    </div>
  );
}
