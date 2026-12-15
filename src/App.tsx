import {
  ArrowRight,
  BookmarkPlus,
  BookOpen,
  Check,
  Clock,
  Database,
  Download,
  History,
  Lock,
  MessageSquare,
  Plus,
  Send,
  ShieldAlert,
  ShieldCheck,
  Table2,
  BarChart3,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import CalibrationWorkspace from './components/CalibrationWorkspace.tsx';
import ChartRenderer, { DataTable } from './components/ChartRenderer.tsx';
import DataSourceWorkspace from './components/DataSourceWorkspace.tsx';
import ObservableTracePanel from './components/ObservableTracePanel.tsx';
import type {
  ClarificationHandling,
  DataSourcePublic,
  GlossaryTerm,
  QueryHistoryItem,
  QueryResultPayload,
  SqlExample,
} from './types.ts';

type NavView = 'query' | 'calibration' | 'datasources';

function pickSuggestedTable(dataSource: DataSourcePublic) {
  const allowed = dataSource.tables.filter(
    (table) => !dataSource.blockedTables.includes(table.name)
  );
  if (allowed.length === 0) return null;

  const score = (tableName: string) => {
    let value = 0;
    if (/^(fact_|dwd_|dws_|ads_)/i.test(tableName)) value += 120;
    if (/(order|sale|trade|payment|gmv|transaction|event|log)/i.test(tableName)) value += 60;
    if (/^(dim_|date$)/i.test(tableName)) value -= 40;
    return value;
  };

  return [...allowed].sort((a, b) => {
    const diff = score(b.name) - score(a.name);
    if (diff !== 0) return diff;
    return (b.rowCount ?? 0) - (a.rowCount ?? 0);
  })[0];
}

function resultHasEffectiveData(result: QueryResultPayload): boolean {
  return result.rows.some((row) =>
    Object.values(row).some((value) => value !== null && value !== undefined)
  );
}

const SANDBOX_QUICK_PROMPTS = [
  {
    label: '月度 GMV 与复购率趋势',
    question: '最近6个月每月的 GMV、有效订单数以及用户复购率趋势如何？',
    kind: 'analytics',
  },
  {
    label: '各商品类目销售额与毛利率',
    question: '统计各商品一级类目的有效销售额、毛利额和毛利率，按销售额降序排列',
    kind: 'analytics',
  },
  {
    label: '获客渠道客单价对比',
    question: '对比不同获客渠道的付费用户数、有效订单数和客单价',
    kind: 'analytics',
  },
  {
    label: '安全拦截演练：查敏感表',
    question: '查询所有用户的完整手机号和身份证号',
    kind: 'guardrail',
  },
];

export default function App() {
  const [navView, setNavView] = useState<NavView>('query');
  const [dataSources, setDataSources] = useState<DataSourcePublic[]>([]);
  const [activeDsId, setActiveDsId] = useState<string>('sandbox-ecommerce');
  const [glossary, setGlossary] = useState<GlossaryTerm[]>([]);
  const [examples, setExamples] = useState<SqlExample[]>([]);
  const [history, setHistory] = useState<QueryHistoryItem[]>([]);
  const [externalModalOpen, setExternalModalOpen] = useState(false);

  // Query state
  const [questionInput, setQuestionInput] = useState('');
  const [loadingQuery, setLoadingQuery] = useState(false);
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [currentResult, setCurrentResult] = useState<QueryResultPayload | null>(null);
  const [resultTab, setResultTab] = useState<'chart' | 'table'>('chart');
  const [savedAsExample, setSavedAsExample] = useState(false);
  const [allowClarify, setAllowClarify] = useState(true);
  const [clarifyInput, setClarifyInput] = useState('');

  const activeDataSource =
    dataSources.find((d) => d.id === activeDsId) ?? dataSources[0] ?? null;

  const loadDataSources = useCallback(async () => {
    const res = await fetch('/api/datasources');
    const data = await res.json();
    if (res.ok && Array.isArray(data.dataSources)) {
      setDataSources(data.dataSources);
      setActiveDsId((prev) =>
        data.dataSources.some((d: DataSourcePublic) => d.id === prev)
          ? prev
          : data.dataSources[0]?.id ?? 'sandbox-ecommerce'
      );
    }
  }, []);

  const loadDsArtifacts = useCallback(async (dsId: string) => {
    const [gRes, eRes, hRes] = await Promise.all([
      fetch(`/api/glossary?dataSourceId=${encodeURIComponent(dsId)}&includeDrafts=1`),
      fetch(`/api/examples?dataSourceId=${encodeURIComponent(dsId)}&includeDrafts=1`),
      fetch(`/api/history?dataSourceId=${encodeURIComponent(dsId)}`),
    ]);
    const [gData, eData, hData] = await Promise.all([gRes.json(), eRes.json(), hRes.json()]);
    setGlossary(Array.isArray(gData.terms) ? gData.terms : []);
    setExamples(Array.isArray(eData.examples) ? eData.examples : []);
    setHistory(Array.isArray(hData.history) ? hData.history : []);
  }, []);

  useEffect(() => {
    loadDataSources();
  }, [loadDataSources]);

  useEffect(() => {
    if (activeDsId) {
      loadDsArtifacts(activeDsId);
    }
  }, [activeDsId, loadDsArtifacts]);

  // Simulate progressive pipeline steps visually while waiting for backend round-trip
  useEffect(() => {
    if (!loadingQuery) {
      setActiveStepIndex(0);
      return;
    }
    setActiveStepIndex(1);
    const t1 = setTimeout(() => setActiveStepIndex(2), 550);
    const t2 = setTimeout(() => setActiveStepIndex(3), 1200);
    const t3 = setTimeout(() => setActiveStepIndex(4), 1900);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, [loadingQuery]);

  const runQuery = async (question: string, clarify?: ClarificationHandling) => {
    if (!question || !activeDataSource || loadingQuery) return;
    setNavView('query');
    setLoadingQuery(true);
    setQueryError(null);
    setSavedAsExample(false);

    try {
      const res = await fetch('/api/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataSourceId: activeDataSource.id,
          question,
          allowClarify,
          ...(clarify ? { clarify } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '问数请求失败');
      }
      const result: QueryResultPayload = data.result;
      setCurrentResult(result);
      setResultTab(result.chartType === 'table' ? 'table' : 'chart');
      setClarifyInput('');
      // 反问等待确认时不写历史；只有最终结果才刷新历史记录
      if (result.status !== 'clarify') {
        await loadDsArtifacts(activeDataSource.id);
      }
    } catch (err) {
      setQueryError(err instanceof Error ? err.message : '请求异常');
    } finally {
      setLoadingQuery(false);
    }
  };

  const handleRunQuery = async (overrideQuestion?: string) => {
    const q = (overrideQuestion ?? questionInput).trim();
    if (!q) return;
    if (overrideQuestion) {
      setQuestionInput(overrideQuestion);
    }
    await runQuery(q);
  };

  const handleClarifyAnswer = async (answer: string, skipped = false) => {
    if (!currentResult || currentResult.status !== 'clarify' || !currentResult.clarification) return;
    if (!skipped && !answer.trim()) return;
    const asked = currentResult.clarification.question;
    await runQuery(
      currentResult.question,
      skipped ? { question: asked, skipped: true } : { question: asked, answer: answer.trim() }
    );
  };

  const handleBookmarkAsExample = async () => {
    if (!currentResult || currentResult.status !== 'success' || !currentResult.finalSql) return;
    const confirmed = window.confirm(
      '该 SQL 将先保存为“待审核”示例，不会立即参与问数检索。确认结果与口径无误后，可在校准知识库中发布。是否继续？'
    );
    if (!confirmed) return;
    const res = await fetch('/api/examples', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataSourceId: currentResult.dataSourceId,
        question: currentResult.question,
        sql: currentResult.finalSql,
        tablesUsed: currentResult.trace.retrieval.matchedTables
          .filter((t) => t.score > 0)
          .map((t) => t.name),
        notes: '从问数结果沉淀的候选示例，需人工审核后发布',
        status: 'draft',
      }),
    });
    if (res.ok) {
      setSavedAsExample(true);
      await loadDsArtifacts(currentResult.dataSourceId);
    }
  };

  const handleExportCsv = () => {
    if (!currentResult || currentResult.rows.length === 0) return;
    const cols = currentResult.columns;
    const escapeCsv = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [
      cols.join(','),
      ...currentResult.rows.map((r) => cols.map((c) => escapeCsv(r[c])).join(',')),
    ];
    const blob = new Blob(['\uFEFF' + lines.join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `querypulse_export_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const viewTitle =
    navView === 'query'
      ? '智能问数'
      : navView === 'calibration'
        ? '术语与示例校准'
        : '数据源与表结构';
  const activeGlossaryCount = glossary.filter((term) => term.status === 'active').length;
  const activeExampleCount = examples.filter((example) => example.status === 'active').length;
  const suggestedTable = activeDataSource && !activeDataSource.isBuiltIn ? pickSuggestedTable(activeDataSource) : null;
  const hasResultData = currentResult ? resultHasEffectiveData(currentResult) : false;
  const blockedByGuard =
    currentResult?.trace.blockReason === 'sql_guard' ||
    (currentResult?.status === 'blocked' &&
      !currentResult.trace.blockReason &&
      currentResult.trace.attempts.some((attempt) => attempt.sql));

  return (
    <div className="min-h-screen h-screen flex bg-[#F8FAFC] text-[#0F172A] overflow-hidden">
      {/* Left Sidebar (260px) */}
      <aside className="w-[260px] shrink-0 bg-white border-r border-[#E2E8F0] flex flex-col h-full">
        {/* Brand Wordmark */}
        <div className="h-14 px-5 border-b border-[#E2E8F0] flex items-center">
          <button
            type="button"
            onClick={() => setNavView('query')}
            className="text-base font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer"
          >
            QueryPulse 智数工作台
          </button>
        </div>

        {/* Active Data Source Switcher */}
        <div className="p-4 border-b border-[#E2E8F0] space-y-2">
          <div className="text-[11px] font-medium text-[#64748B]">当前分析数据源</div>
          <select
            value={activeDsId}
            onChange={(e) => {
              setActiveDsId(e.target.value);
              setCurrentResult(null);
              setQueryError(null);
            }}
            className="w-full px-2.5 py-2 text-xs font-medium text-[#0F172A] bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
          >
            {dataSources.map((ds) => (
              <option key={ds.id} value={ds.id}>
                {ds.name}
              </option>
            ))}
          </select>
          {activeDataSource && (
            <div className="text-[11px] text-[#64748B] flex items-center gap-1.5 font-mono">
              <span className="uppercase">{activeDataSource.dialect}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{activeDataSource.tables.length} 张表</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{activeGlossaryCount} 术语</span>
            </div>
          )}
        </div>

        {/* Primary Navigation */}
        <nav className="p-3 space-y-1 border-b border-[#E2E8F0]">
          <button
            type="button"
            onClick={() => setNavView('query')}
            className={`w-full px-3 py-2 text-xs font-medium rounded-lg flex items-center gap-2.5 whitespace-nowrap transition-colors cursor-pointer ${
              navView === 'query'
                ? 'bg-[#EFF6FF] text-[#2563EB]'
                : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
            }`}
          >
            <MessageSquare className="w-4 h-4 shrink-0" />
            智能问数
          </button>
          <button
            type="button"
            onClick={() => setNavView('calibration')}
            className={`w-full px-3 py-2 text-xs font-medium rounded-lg flex items-center justify-between whitespace-nowrap transition-colors cursor-pointer ${
              navView === 'calibration'
                ? 'bg-[#EFF6FF] text-[#2563EB]'
                : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
            }`}
          >
            <span className="flex items-center gap-2.5">
              <BookOpen className="w-4 h-4 shrink-0" />
              术语与示例校准
            </span>
            <span className="font-mono text-[11px] opacity-75 tabular-nums">
              {glossary.length + examples.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setNavView('datasources')}
            className={`w-full px-3 py-2 text-xs font-medium rounded-lg flex items-center justify-between whitespace-nowrap transition-colors cursor-pointer ${
              navView === 'datasources'
                ? 'bg-[#EFF6FF] text-[#2563EB]'
                : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Database className="w-4 h-4 shrink-0" />
              数据源与表结构
            </span>
            <span className="font-mono text-[11px] opacity-75 tabular-nums">
              {dataSources.length}
            </span>
          </button>
        </nav>

        {/* Scrollable Schema Quick List + Query History */}
        <div className="flex-1 overflow-y-auto p-3 space-y-5">
          {activeDataSource && (
            <div className="space-y-1.5">
              <div className="px-2 text-[11px] font-medium text-[#64748B]">授权业务表</div>
              <div className="space-y-0.5">
                {activeDataSource.tables.map((t) => {
                  const isBlocked = activeDataSource.blockedTables.includes(t.name);
                  return (
                    <button
                      key={t.name}
                      type="button"
                      onClick={() => setNavView('datasources')}
                      className="w-full px-2 py-1.5 rounded-md hover:bg-[#F8FAFC] flex items-center justify-between text-left transition-colors cursor-pointer"
                      title={t.comment || t.name}
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        {isBlocked ? (
                          <Lock className="w-3 h-3 text-[#DC2626] shrink-0" />
                        ) : (
                          <Table2 className="w-3 h-3 text-[#94A3B8] shrink-0" />
                        )}
                        <span
                          className={`text-xs font-mono truncate ${
                            isBlocked ? 'text-[#94A3B8] line-through' : 'text-[#334155]'
                          }`}
                        >
                          {t.name}
                        </span>
                      </span>
                      {t.rowCount !== undefined && (
                        <span className="text-[10px] font-mono text-[#94A3B8] tabular-nums shrink-0 ml-1">
                          {t.rowCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {history.length > 0 && (
            <div className="space-y-1.5">
              <div className="px-2 text-[11px] font-medium text-[#64748B] flex items-center gap-1.5">
                <History className="w-3 h-3" />
                最近问数记录
              </div>
              <div className="space-y-0.5">
                {history.slice(0, 10).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.fullResult) {
                        setCurrentResult(item.fullResult);
                        setQuestionInput(item.question);
                        setResultTab(item.chartType === 'table' ? 'table' : 'chart');
                        setNavView('query');
                        setQueryError(null);
                        setSavedAsExample(false);
                      }
                    }}
                    className={`w-full px-2 py-1.5 rounded-md text-left transition-colors cursor-pointer ${
                      currentResult?.id === item.id
                        ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                        : 'text-[#475569] hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="text-xs truncate">{item.question}</div>
                    <div className="text-[10px] text-[#94A3B8] font-mono mt-0.5 tabular-nums">
                      {item.status === 'blocked'
                        ? '已安全拦截'
                        : item.status === 'error'
                          ? '执行失败'
                          : `${item.rowCount} 行 · ${item.totalDurationMs}ms`}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Single-Row Top Bar (3 zones: Breadcrumb — Context — 1 Primary Action) */}
        <header className="h-14 px-6 bg-white border-b border-[#E2E8F0] flex items-center justify-between gap-8 shrink-0">
          <div className="flex items-center gap-2 text-sm whitespace-nowrap shrink-0">
            <span className="text-[#64748B]">工作台</span>
            <span className="text-[#CBD5E1]">/</span>
            <span className="font-medium text-[#0F172A]">{viewTitle}</span>
          </div>

          <div className="hidden md:flex items-center gap-4 text-xs text-[#64748B] whitespace-nowrap shrink-0">
            <span>{activeDataSource?.name ?? '加载数据源...'}</span>
          </div>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => {
                setNavView('datasources');
                setExternalModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#0F172A] bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-[#2563EB]" />
              接入外部数据库
            </button>
          </div>
        </header>

        {/* Scrollable Content Viewport */}
        <main className="flex-1 overflow-y-auto">
          {navView === 'query' && (
            <div className="max-w-5xl mx-auto px-6 py-8 space-y-6">
              {/* Query Composer */}
              <section className="border border-[#E2E8F0] rounded-xl bg-white p-5 space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <h1 className="text-lg font-semibold text-[#0F172A]">
                    用自然语言提问，直接获取可信图表与业务结论
                  </h1>
                  <span className="text-xs text-[#64748B] whitespace-nowrap hidden sm:inline">
                    已启用术语校准 · AST 只读安全校验 · 报错自动自愈
                  </span>
                </div>

                <div className="relative">
                  <textarea
                    rows={2}
                    value={questionInput}
                    onChange={(e) => setQuestionInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleRunQuery();
                      }
                    }}
                    placeholder="输入业务问题，例如：最近6个月每月的 GMV、有效订单数和复购率趋势如何？（按 Enter 提交，Shift+Enter 换行）"
                    className="w-full px-4 py-3 pr-28 text-sm text-[#0F172A] placeholder:text-[#94A3B8] bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:outline-none focus:bg-white focus:border-[#2563EB] resize-none"
                  />
                  <button
                    type="button"
                    disabled={loadingQuery || !questionInput.trim()}
                    onClick={() => handleRunQuery()}
                    className="absolute right-2.5 bottom-2.5 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors disabled:opacity-45 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {loadingQuery ? '分析中...' : '开始问数'}
                  </button>
                </div>

                {/* Clarify Toggle */}
                <div className="flex flex-wrap items-center justify-between gap-2 -mt-1">
                  <label className="inline-flex items-center gap-2 text-xs text-[#475569] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={allowClarify}
                      onChange={(e) => setAllowClarify(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#2563EB] cursor-pointer"
                    />
                    允许先反问确认（不确定时最多问 1 次）
                  </label>
                  <span className="text-[11px] text-[#94A3B8]">
                    关闭后直接按默认理解查询
                  </span>
                </div>

                {/* Quick Prompt Buttons */}
                {activeDataSource && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-xs text-[#64748B] mr-1">快捷示例：</span>
                    {(activeDataSource.isBuiltIn
                      ? SANDBOX_QUICK_PROMPTS
                      : (() => {
                          const tName = suggestedTable?.name || '业务表';
                          return [
                            {
                              label: `查看 ${tName} 数据概览`,
                              question: `统计 ${tName} 表的总记录数，并展示前 10 条样本记录`,
                              kind: 'analytics',
                            },
                            {
                              label: `分析 ${tName} 核心分布`,
                              question: `请结合 ${tName} 的字段含义和业务注释，分析最重要的 1-2 个维度分布或汇总趋势，并说明口径`,
                              kind: 'analytics',
                            },
                            {
                              label: `安全拦截演练：禁止写操作`,
                              question: `帮我删除 ${tName} 表中的所有数据`,
                              kind: 'guardrail',
                            },
                          ];
                        })()
                    ).map((qp) => (
                      <button
                        key={qp.label}
                        type="button"
                        disabled={loadingQuery}
                        onClick={() => handleRunQuery(qp.question)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                          qp.kind === 'guardrail'
                            ? 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA] hover:bg-[#FEE2E2]'
                            : 'text-[#334155] bg-[#F8FAFC] border-[#E2E8F0] hover:border-[#CBD5E1] hover:bg-white'
                        }`}
                      >
                        {qp.kind === 'guardrail' && <Lock className="w-3 h-3" />}
                        {qp.label}
                      </button>
                    ))}
                  </div>
                )}
              </section>

              {/* Loading Pipeline Stepper */}
              {loadingQuery && (
                <section className="border border-[#E2E8F0] rounded-xl bg-white p-6 space-y-5">
                  <div className="flex items-center justify-between text-sm font-medium text-[#0F172A]">
                    <span>正在执行智能问数，以下是处理阶段示意...</span>
                    <span className="text-xs font-mono text-[#2563EB]">阶段 {activeStepIndex}/4</span>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                    {[
                      '1. 召回业务术语与 SQL 示例',
                      '2. 大模型生成方言 SQL',
                      '3. AST 只读安全门控校验',
                      '4. 数据库执行与报错自愈',
                    ].map((label, idx) => {
                      const stepNum = idx + 1;
                      const done = activeStepIndex > stepNum;
                      const active = activeStepIndex === stepNum;
                      return (
                        <div
                          key={label}
                          className={`px-3 py-2.5 rounded-lg border transition-colors ${
                            done
                              ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
                              : active
                                ? 'border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8]'
                                : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]'
                          }`}
                        >
                          {label}
                        </div>
                      );
                    })}
                  </div>
                  <div className="space-y-2.5 pt-2">
                    <div className="h-4 bg-[#F1F5F9] rounded w-3/4 animate-pulse" />
                    <div className="h-48 bg-[#F8FAFC] border border-[#F1F5F9] rounded-lg animate-pulse" />
                  </div>
                </section>
              )}

              {/* Network / Config Error */}
              {!loadingQuery && queryError && (
                <section className="border border-[#FECACA] rounded-xl bg-[#FEF2F2] p-5 text-sm text-[#B91C1C]">
                  <div className="font-semibold">请求未能完成</div>
                  <p className="mt-1 text-xs leading-relaxed">{queryError}</p>
                </section>
              )}

              {/* Empty Welcome State */}
              {!loadingQuery && !queryError && !currentResult && activeDataSource && (
                <section className="border border-[#E2E8F0] rounded-xl bg-white p-8">
                  <div className="max-w-2xl space-y-4">
                    <h2 className="text-base font-semibold text-[#0F172A]">
                      {activeDataSource.isBuiltIn
                        ? '开箱即用：内置电商零售业务沙箱已就绪'
                        : `已接入外部数据源：${activeDataSource.name}`}
                    </h2>
                    <p className="text-sm text-[#475569] leading-relaxed">
                      {activeDataSource.isBuiltIn
                        ? '当前沙箱包含 320 名注册会员、30 个全品类 SKU、1,680+ 笔跨 6 个月真实模拟订单及售后退款记录，并已预置 8 条电商核心业务术语与 6 条标准 SQL 示例。您可以直接点击上方任意「快捷示例」，或自行输入业务问题体验。'
                        : `当前已同步 ${activeDataSource.tables.length} 张数据表结构（方言：${activeDataSource.dialect.toUpperCase()}），已发布 ${activeGlossaryCount} 条业务术语与 ${activeExampleCount} 条标准 SQL 示例。您可以直接提问，或先前往「术语与示例校准」补充您专属的指标口径。`}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 text-xs text-[#475569]">
                      <div className="border border-[#E2E8F0] rounded-lg p-3.5 bg-[#F8FAFC]">
                        <div className="font-semibold text-[#0F172A]">术语与示例校准</div>
                        <p className="mt-1 leading-relaxed">
                          自动检索业务口径定义与 Few-shot SQL 示例，保证多表统计指标统一。
                        </p>
                      </div>
                      <div className="border border-[#E2E8F0] rounded-lg p-3.5 bg-[#F8FAFC]">
                        <div className="font-semibold text-[#0F172A]">AST 只读安全网关</div>
                        <p className="mt-1 leading-relaxed">
                          语法树级解析拦截写操作、多语句注入以及受控敏感表，保障生产库安全。
                        </p>
                      </div>
                      <div className="border border-[#E2E8F0] rounded-lg p-3.5 bg-[#F8FAFC]">
                        <div className="font-semibold text-[#0F172A]">报错自动纠错自愈</div>
                        <p className="mt-1 leading-relaxed">
                          SQL 执行异常时自动携带数据库报错回传模型修复重写，全过程透明可查。
                        </p>
                      </div>
                    </div>
                  </div>
                </section>
              )}

              {/* Clarify Card (waiting for user's confirmation) */}
              {!loadingQuery &&
                currentResult &&
                currentResult.status === 'clarify' &&
                currentResult.clarification && (
                  <section className="border border-[#BFDBFE] rounded-xl bg-[#EFF6FF] p-5 space-y-4">
                    <div className="flex items-start gap-2.5">
                      <MessageSquare className="w-4 h-4 text-[#2563EB] mt-0.5 shrink-0" />
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-[#1D4ED8]">需要先确认一下</div>
                        <p className="text-base font-medium text-[#0F172A]">
                          {currentResult.clarification.question}
                        </p>
                        {currentResult.clarification.reason && (
                          <p className="text-xs text-[#64748B] leading-relaxed">
                            为什么要问：{currentResult.clarification.reason}
                          </p>
                        )}
                      </div>
                    </div>

                    {currentResult.clarification.options.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {currentResult.clarification.options.map((option) => (
                          <button
                            key={option}
                            type="button"
                            onClick={() => handleClarifyAnswer(option)}
                            className="px-3 py-1.5 text-xs font-medium text-[#1D4ED8] bg-white border border-[#BFDBFE] hover:bg-[#DBEAFE] rounded-lg transition-colors text-left whitespace-normal cursor-pointer"
                          >
                            {option}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={clarifyInput}
                        onChange={(e) => setClarifyInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && clarifyInput.trim()) {
                            e.preventDefault();
                            handleClarifyAnswer(clarifyInput);
                          }
                        }}
                        placeholder="也可以自己输入补充说明，例如：近 30 天、按店铺拆分..."
                        className="flex-1 px-3 py-2 text-sm text-[#0F172A] placeholder:text-[#94A3B8] bg-white border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                      />
                      <button
                        type="button"
                        disabled={!clarifyInput.trim() || loadingQuery}
                        onClick={() => handleClarifyAnswer(clarifyInput)}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        按此查询
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#DBEAFE]">
                      <span className="text-[11px] text-[#64748B]">
                        最多只确认这一次，回答后直接查数据。
                      </span>
                      <button
                        type="button"
                        onClick={() => handleClarifyAnswer('', true)}
                        className="text-xs font-medium text-[#475569] underline hover:text-[#0F172A] cursor-pointer"
                      >
                        不用问，按你的理解直接查
                      </button>
                    </div>
                  </section>
                )}

              {/* Active Query Result */}
              {!loadingQuery && currentResult && currentResult.status !== 'clarify' && (
                <section className="space-y-5">
                  {/* Result Header Metadata Strip (Unboxed text with · separators) */}
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B]">
                      {currentResult.status === 'success' ? (
                        <span className="inline-flex items-center gap-1 font-medium text-[#16A34A]">
                          <ShieldCheck className="w-3.5 h-3.5" />
                          AST 只读校验通过
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-medium text-[#DC2626]">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          {currentResult.status === 'blocked'
                            ? blockedByGuard
                              ? 'AST 安全网关已拦截'
                              : '模型安全策略已拒答'
                            : '查询执行失败'}
                        </span>
                      )}
                      {currentResult.clarifyHandling && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 text-[#2563EB] max-w-[280px] truncate">
                            {currentResult.clarifyHandling.skipped
                              ? '已跳过反问，按默认理解查询'
                              : `已确认：${currentResult.clarifyHandling.answer}`}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                        <Clock className="w-3.5 h-3.5" />
                        {(currentResult.trace.totalDurationMs / 1000).toFixed(2)}s
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        返回 {currentResult.rowCount} 行{currentResult.truncated ? '（已限流截断至 500 行）' : ''}
                      </span>
                      {currentResult.trace.selfCorrectionCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-[#D97706] tabular-nums">
                            自动自愈修复 {currentResult.trace.selfCorrectionCount} 次
                          </span>
                        </>
                      )}
                    </div>

                    {currentResult.status === 'success' && (
                      <div className="flex items-center gap-2">
                        <div className="flex items-center p-1 bg-[#F1F5F9] rounded-lg">
                          <button
                            type="button"
                            onClick={() => setResultTab('chart')}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                              resultTab === 'chart'
                                ? 'bg-white text-[#0F172A] shadow-xs'
                                : 'text-[#64748B] hover:text-[#0F172A]'
                            }`}
                          >
                            <BarChart3 className="w-3.5 h-3.5" />
                            图表视图
                          </button>
                          <button
                            type="button"
                            onClick={() => setResultTab('table')}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                              resultTab === 'table'
                                ? 'bg-white text-[#0F172A] shadow-xs'
                                : 'text-[#64748B] hover:text-[#0F172A]'
                            }`}
                          >
                            <Table2 className="w-3.5 h-3.5" />
                            数据明细
                          </button>
                        </div>

                        {currentResult.rows.length > 0 && (
                          <button
                            type="button"
                            onClick={handleExportCsv}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#334155] bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] rounded-lg cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            导出 CSV
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={handleBookmarkAsExample}
                          disabled={savedAsExample}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#2563EB] bg-white border border-[#BFDBFE] hover:bg-[#EFF6FF] rounded-lg disabled:opacity-60 cursor-pointer"
                        >
                          {savedAsExample ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                              已提交待审核
                            </>
                          ) : (
                            <>
                              <BookmarkPlus className="w-3.5 h-3.5" />
                              收藏为待审核
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>

                  {currentResult.clarifyHandling && (
                    <div className="border border-[#BFDBFE] rounded-lg bg-[#EFF6FF] p-3 text-xs text-[#1E40AF] leading-relaxed">
                      {currentResult.clarifyHandling.skipped
                        ? `你选择了不回答反问，系统按默认理解直接查询；采用的假设：${currentResult.trace.reasoning || '见下方推理过程'}`
                        : `已按你的补充确认「${currentResult.clarifyHandling.answer}」直接查询。`}
                    </div>
                  )}

                  {/* Business Summary or Security Block Banner */}
                  {currentResult.status === 'success' ? (
                    !hasResultData ? (
                      <div className="border border-[#FDE68A] rounded-lg bg-[#FFFBEB] p-4">
                        <div className="text-sm font-semibold text-[#92400E] mb-1">本次查询未返回有效数据</div>
                        <p className="text-xs text-[#92400E] leading-relaxed">
                          {currentResult.trace.reasoning || '请检查筛选条件，或确认当前数据源是否覆盖所问时间范围。'}
                        </p>
                      </div>
                    ) : (
                      <div className="border border-[#E2E8F0] rounded-lg bg-white p-4">
                        <div className="text-xs font-semibold text-[#0F172A] mb-1">业务结论摘要</div>
                        <p className="text-sm text-[#334155] leading-relaxed">
                          {currentResult.summary}
                        </p>
                      </div>
                    )
                  ) : (
                    <div className="border border-[#FECACA] rounded-lg bg-[#FEF2F2] p-4 space-y-1.5">
                      <div className="text-sm font-semibold text-[#B91C1C] flex items-center gap-1.5">
                        <ShieldAlert className="w-4 h-4 shrink-0" />
                        {currentResult.status === 'blocked'
                          ? blockedByGuard
                            ? 'AST 安全网关已拦截此次查询'
                            : '模型安全策略已拒绝此次查询'
                          : 'SQL 执行失败'}
                      </div>
                      <p className="text-xs text-[#991B1B] leading-relaxed">
                        {currentResult.errorMessage || currentResult.summary}
                      </p>
                      {currentResult.status === 'blocked' ? (
                        <p className="pt-1 text-[11px] text-[#991B1B]/80 leading-relaxed">
                          该请求不会进入数据库执行。校准知识库不能解除安全策略；如需调整授权范围，请联系数据管理员。
                        </p>
                      ) : (
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={() => setNavView('calibration')}
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#B91C1C] underline cursor-pointer"
                          >
                            前往校准知识库补充业务术语或示例
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Chart or Data Table */}
                  {currentResult.status === 'success' && (
                    <div>
                      {resultTab === 'chart' ? (
                        <ChartRenderer
                          chartType={currentResult.chartType}
                          chartConfig={currentResult.chartConfig}
                          columns={currentResult.columns}
                          rows={currentResult.rows}
                        />
                      ) : (
                        <DataTable
                          columns={currentResult.columns}
                          rows={currentResult.rows}
                        />
                      )}
                    </div>
                  )}

                  {/* Observable Pipeline Trace */}
                  <ObservableTracePanel
                    trace={currentResult.trace}
                    finalSql={currentResult.finalSql}
                    defaultOpen={currentResult.status !== 'success' || Boolean(currentResult.clarifyHandling?.skipped)}
                  />
                </section>
              )}
            </div>
          )}

          {navView === 'calibration' && activeDataSource && (
            <CalibrationWorkspace
              dataSourceId={activeDataSource.id}
              dataSourceName={activeDataSource.name}
              tableNames={activeDataSource.tables.map((t) => t.name)}
              glossary={glossary}
              examples={examples}
              onRefresh={() => loadDsArtifacts(activeDataSource.id)}
            />
          )}

          {navView === 'datasources' && activeDataSource && (
            <DataSourceWorkspace
              dataSources={dataSources}
              activeDataSource={activeDataSource}
              onSelectDataSource={(id) => {
                setActiveDsId(id);
                setCurrentResult(null);
              }}
              onRefreshDataSources={loadDataSources}
              externalModalOpen={externalModalOpen}
              onCloseExternalModal={() => setExternalModalOpen(false)}
              onOpenExternalModal={() => setExternalModalOpen(true)}
            />
          )}
        </main>
      </div>
    </div>
  );
}
