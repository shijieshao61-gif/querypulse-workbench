import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Database,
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

type TraceTab = 'sql' | 'glossary' | 'examples' | 'tables';

export default function ObservableTracePanel({
  trace,
  finalSql,
  defaultOpen = false,
}: ObservableTracePanelProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen || trace.selfCorrectionCount > 0 || trace.securityStatus === 'blocked');
  const [activeTab, setActiveTab] = useState<TraceTab>('sql');
  const [copied, setCopied] = useState(false);

  const handleCopySql = async () => {
    if (!finalSql) return;
    await navigator.clipboard.writeText(finalSql);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="border border-[#E2E8F0] rounded-lg bg-white overflow-hidden">
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[#F8FAFC] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-3 min-w-0">
          {trace.securityStatus === 'passed' ? (
            <ShieldCheck className="w-4 h-4 text-[#16A34A] shrink-0" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-[#DC2626] shrink-0" />
          )}
          <span className="text-sm font-medium text-[#0F172A] whitespace-nowrap">
            问数全链路透明追踪
          </span>
          <span className="text-xs text-[#64748B] truncate">
            命中 {trace.retrieval.recalledTerms.length} 个术语 ·{' '}
            {trace.retrieval.recalledExamples.length} 条标准示例 ·{' '}
            尝试 {trace.attempts.length} 次
            {trace.selfCorrectionCount > 0 ? `（含 ${trace.selfCorrectionCount} 次有效自愈）` : ''}
          </span>
          {trace.securityStatus === 'blocked' && (
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#FEF2F2] text-[#B91C1C] border border-[#FECACA] whitespace-nowrap">
              {trace.blockReason === 'sql_guard' ? 'AST 安全网关拦截' : '模型安全拒答'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0 text-xs text-[#64748B]">
          <span>{isOpen ? '收起详情' : '展开详情'}</span>
          {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </div>
      </button>

      {isOpen && (
        <div className="border-t border-[#E2E8F0]">
          {/* Sub-navigation tabs */}
          <div className="px-4 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between gap-4 overflow-x-auto">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setActiveTab('sql')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                  activeTab === 'sql'
                    ? 'bg-white text-[#0F172A] border border-[#E2E8F0]'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                SQL 轨迹与安全校验 ({trace.attempts.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('glossary')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                  activeTab === 'glossary'
                    ? 'bg-white text-[#0F172A] border border-[#E2E8F0]'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                召回业务术语 ({trace.retrieval.recalledTerms.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('examples')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                  activeTab === 'examples'
                    ? 'bg-white text-[#0F172A] border border-[#E2E8F0]'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                参考 SQL 示例 ({trace.retrieval.recalledExamples.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('tables')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                  activeTab === 'tables'
                    ? 'bg-white text-[#0F172A] border border-[#E2E8F0]'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                Schema 召回排序 ({trace.retrieval.matchedTables.length})
              </button>
            </div>

            {finalSql && (
              <button
                type="button"
                onClick={handleCopySql}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#475569] hover:text-[#0F172A] bg-white border border-[#E2E8F0] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-[#16A34A]" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? '已复制 SQL' : '复制 SQL'}
              </button>
            )}
          </div>

          <div className="p-4 space-y-4">
            {activeTab === 'sql' && (
              <>
                {trace.reasoning && (
                  <div className="text-xs leading-relaxed text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] rounded-md p-3">
                    <span className="font-semibold text-[#0F172A]">推理口径说明：</span>
                    {trace.reasoning}
                  </div>
                )}

                <div className="space-y-3">
                  {trace.attempts.map((att) => (
                    <div
                      key={att.attempt}
                      className="border border-[#E2E8F0] rounded-md overflow-hidden"
                    >
                      <div className="px-3.5 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 font-medium text-[#0F172A]">
                          <Code2 className="w-3.5 h-3.5 text-[#64748B]" />
                          <span>
                            第 {att.attempt} 次生成{att.attempt > 1 ? '（自愈重试）' : ''}
                          </span>
                          <span aria-hidden="true" className="text-[#CBD5E1]">·</span>
                          <span className="font-mono text-[#64748B] tabular-nums">{att.durationMs} ms</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {!att.astPassed ? (
                            <span className="inline-flex items-center gap-1 text-[#DC2626] font-medium">
                              <ShieldAlert className="w-3.5 h-3.5" />
                              {!att.sql && trace.blockReason === 'model_refusal' ? '模型安全拒答' : '安全/语法拦截'}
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
              </>
            )}

            {activeTab === 'glossary' && (
              <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
                {trace.retrieval.recalledTerms.length === 0 ? (
                  <div className="p-4 text-xs text-[#64748B]">
                    本次提问未命中特定术语，模型直接基于授权表结构字段进行推理。
                  </div>
                ) : (
                  trace.retrieval.recalledTerms.map((term) => (
                    <div key={term.id} className="p-3.5 space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[#0F172A] inline-flex items-center gap-1.5">
                          <BookOpen className="w-3.5 h-3.5 text-[#2563EB]" />
                          {term.term}
                        </span>
                        <span className="font-mono text-[#64748B] tabular-nums">
                          匹配权重 {term.score}
                        </span>
                      </div>
                      <pre className="text-xs font-mono text-[#334155] bg-[#F8FAFC] border border-[#E2E8F0] rounded px-2.5 py-1.5 overflow-x-auto">
                        {term.sqlFormula}
                      </pre>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'examples' && (
              <div className="space-y-3">
                {trace.retrieval.recalledExamples.length === 0 ? (
                  <div className="p-4 border border-[#E2E8F0] rounded-md text-xs text-[#64748B]">
                    未命中相似的标准 SQL 示例；您可以点击结果右上角「收藏为标准示例」沉淀本次问答。
                  </div>
                ) : (
                  trace.retrieval.recalledExamples.map((ex) => (
                    <div key={ex.id} className="border border-[#E2E8F0] rounded-md overflow-hidden">
                      <div className="px-3.5 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between text-xs">
                        <span className="font-medium text-[#0F172A]">{ex.question}</span>
                        <span className="font-mono text-[#64748B] tabular-nums shrink-0 ml-2">
                          相似度 {ex.score}
                        </span>
                      </div>
                      <pre className="p-3 text-xs font-mono text-[#334155] overflow-x-auto leading-relaxed">
                        {ex.sql}
                      </pre>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'tables' && (
              <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
                {trace.retrieval.matchedTables.map((tb) => (
                  <div key={tb.name} className="px-3.5 py-2.5 flex items-center justify-between gap-4 text-xs">
                    <div className="min-w-0">
                      <div className="font-mono font-medium text-[#0F172A] inline-flex items-center gap-1.5">
                        <Database className="w-3.5 h-3.5 text-[#64748B]" />
                        {tb.name}
                      </div>
                      {tb.comment && (
                        <div className="text-[#64748B] mt-0.5 truncate">{tb.comment}</div>
                      )}
                    </div>
                    <div className="text-right shrink-0 text-[#475569]">{tb.reason}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
