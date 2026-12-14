import { BookOpen, Check, Code2, Edit3, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { CalibrationStatus, GlossaryTerm, SqlExample } from '../types.ts';

interface CalibrationWorkspaceProps {
  dataSourceId: string;
  dataSourceName: string;
  tableNames: string[];
  glossary: GlossaryTerm[];
  examples: SqlExample[];
  onRefresh: () => Promise<void>;
}

export default function CalibrationWorkspace({
  dataSourceId,
  dataSourceName,
  tableNames,
  glossary,
  examples,
  onRefresh,
}: CalibrationWorkspaceProps) {
  const [subTab, setSubTab] = useState<'glossary' | 'examples'>('glossary');

  // Glossary form state
  const [editingTerm, setEditingTerm] = useState<Partial<GlossaryTerm> | null>(null);
  const [aliasesInput, setAliasesInput] = useState('');
  const [savingTerm, setSavingTerm] = useState(false);

  // Example form state
  const [editingExample, setEditingExample] = useState<Partial<SqlExample> | null>(null);
  const [tablesInput, setTablesInput] = useState('');
  const [savingExample, setSavingExample] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // AI Starter Suggestions state
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<{
    terms: Array<{ term: string; aliases: string[]; definition: string; sqlFormula: string }>;
    examples: Array<{ question: string; sql: string; tablesUsed: string[]; notes: string }>;
  } | null>(null);
  const [adoptedKeys, setAdoptedKeys] = useState<Set<string>>(new Set());

  const handleGenerateSuggestions = async () => {
    setSuggestLoading(true);
    setSuggestError(null);
    setAdoptedKeys(new Set());
    try {
      const res = await fetch('/api/calibration/suggest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataSourceId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '生成建议失败');
      setSuggestions(data);
    } catch (err) {
      setSuggestError(err instanceof Error ? err.message : '生成口径建议失败');
    } finally {
      setSuggestLoading(false);
    }
  };

  const handleAdoptTerm = async (
    t: { term: string; aliases: string[]; definition: string; sqlFormula: string },
    key: string
  ) => {
    const res = await fetch('/api/glossary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataSourceId, ...t, status: 'draft' }),
    });
    if (res.ok) {
      setAdoptedKeys((prev) => new Set(prev).add(key));
      await onRefresh();
    }
  };

  const handleAdoptExample = async (
    ex: { question: string; sql: string; tablesUsed: string[]; notes: string },
    key: string
  ) => {
    const res = await fetch('/api/examples', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataSourceId, ...ex, status: 'draft' }),
    });
    if (res.ok) {
      setAdoptedKeys((prev) => new Set(prev).add(key));
      await onRefresh();
    }
  };

  const openNewTerm = () => {
    setErrorMsg(null);
    setEditingTerm({ term: '', definition: '', sqlFormula: '' });
    setAliasesInput('');
  };

  const openEditTerm = (t: GlossaryTerm) => {
    setErrorMsg(null);
    setEditingTerm(t);
    setAliasesInput(t.aliases.join('、'));
  };

  const saveTerm = async (status: CalibrationStatus) => {
    if (!editingTerm) return;
    if (
      status === 'active' &&
      !window.confirm('发布后该术语会进入后续问数的召回上下文。确认口径定义和 SQL 表达式已核对？')
    ) {
      return;
    }
    setSavingTerm(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/glossary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingTerm.id,
          dataSourceId,
          term: editingTerm.term,
          aliases: aliasesInput.split(/[,，、/]/).map((s) => s.trim()).filter(Boolean),
          definition: editingTerm.definition,
          sqlFormula: editingTerm.sqlFormula,
          status,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存失败');
      setEditingTerm(null);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存术语失败');
    } finally {
      setSavingTerm(false);
    }
  };

  const handleSaveTerm = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveTerm('draft');
  };

  const handleToggleTermStatus = async (term: GlossaryTerm) => {
    const nextStatus: CalibrationStatus = term.status === 'active' ? 'draft' : 'active';
    if (
      nextStatus === 'active' &&
      !window.confirm('发布后该术语会进入后续问数的召回上下文。确认口径已核对？')
    ) {
      return;
    }
    await fetch('/api/glossary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...term, status: nextStatus }),
    });
    await onRefresh();
  };

  const handleDeleteTerm = async (id: string) => {
    if (!window.confirm('删除后无法恢复，确认删除该业务术语？')) return;
    await fetch(`/api/glossary/${id}`, { method: 'DELETE' });
    await onRefresh();
  };

  const openNewExample = () => {
    setErrorMsg(null);
    setEditingExample({ question: '', sql: '', notes: '' });
    setTablesInput('');
  };

  const openEditExample = (ex: SqlExample) => {
    setErrorMsg(null);
    setEditingExample(ex);
    setTablesInput(ex.tablesUsed.join(', '));
  };

  const saveExample = async (status: CalibrationStatus) => {
    if (!editingExample) return;
    if (
      status === 'active' &&
      !window.confirm('发布后该 SQL 会被用于后续相似问题的 Few-Shot 召回。确认已核对 SQL 与结果口径？')
    ) {
      return;
    }
    setSavingExample(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/examples', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingExample.id,
          dataSourceId,
          question: editingExample.question,
          sql: editingExample.sql,
          tablesUsed: tablesInput.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean),
          notes: editingExample.notes,
          status,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存失败');
      setEditingExample(null);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存 SQL 示例失败');
    } finally {
      setSavingExample(false);
    }
  };

  const handleSaveExample = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveExample('draft');
  };

  const handleToggleExampleStatus = async (example: SqlExample) => {
    const nextStatus: CalibrationStatus = example.status === 'active' ? 'draft' : 'active';
    if (
      nextStatus === 'active' &&
      !window.confirm('发布后该 SQL 会被用于后续相似问题的 Few-Shot 召回。确认已核对 SQL 与结果口径？')
    ) {
      return;
    }
    const res = await fetch('/api/examples', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...example, status: nextStatus }),
    });
    if (!res.ok) {
      const data = await res.json();
      setErrorMsg(data.error || '更新示例状态失败');
      return;
    }
    await onRefresh();
  };

  const handleDeleteExample = async (id: string) => {
    if (!window.confirm('删除后无法恢复，确认删除该标准 SQL 示例？')) return;
    await fetch(`/api/examples/${id}`, { method: 'DELETE' });
    await onRefresh();
  };

  const publishedGlossaryCount = glossary.filter((term) => term.status === 'active').length;
  const pendingGlossaryCount = glossary.length - publishedGlossaryCount;
  const publishedExampleCount = examples.filter((example) => example.status === 'active').length;
  const pendingExampleCount = examples.length - publishedExampleCount;

  return (
    <div className="max-w-5xl mx-auto px-6 py-8 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E2E8F0] pb-5">
        <div>
          <h1 className="text-xl font-semibold text-[#0F172A]">术语与标准 SQL 校准知识库</h1>
          <p className="mt-1 text-sm text-[#475569]">
            当前作用域：{dataSourceName} · 只有「已发布」内容才会参与问数检索；推荐或收藏的内容先进入待审核区。
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center p-1 bg-[#F1F5F9] rounded-lg">
            <button
              type="button"
              onClick={() => setSubTab('glossary')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                subTab === 'glossary'
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              业务术语库 ({publishedGlossaryCount} 已发布{pendingGlossaryCount > 0 ? ` · ${pendingGlossaryCount} 待审核` : ''})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('examples')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                subTab === 'examples'
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              标准 SQL 示例 ({publishedExampleCount} 已发布{pendingExampleCount > 0 ? ` · ${pendingExampleCount} 待审核` : ''})
            </button>
          </div>

          <button
            type="button"
            onClick={handleGenerateSuggestions}
            disabled={suggestLoading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#334155] bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-[#2563EB]" />
            {suggestLoading ? '分析表结构中...' : '从表结构生成推荐口径'}
          </button>

          <button
            type="button"
            onClick={subTab === 'glossary' ? openNewTerm : openNewExample}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            {subTab === 'glossary' ? '新增业务术语' : '新增标准 SQL'}
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF]/60 px-4 py-3 text-xs text-[#1E40AF] leading-relaxed">
        治理流程：AI 推荐或问数收藏 → 待审核 → 人工确认并发布 → 才参与后续问数检索。草稿和撤回内容不会影响线上口径。
      </div>

      {suggestError && (
        <div className="text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg p-3.5">
          {suggestError}
        </div>
      )}

      {suggestions && (
        <div className="border border-[#BFDBFE] rounded-lg bg-[#EFF6FF]/40 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold text-[#0F172A]">
              基于当前表结构自动生成的口径与 SQL 推荐（点击采纳后进入待审核，不会直接生效）
            </div>
            <button
              type="button"
              onClick={() => setSuggestions(null)}
              className="text-xs text-[#64748B] hover:text-[#0F172A] cursor-pointer"
            >
              关闭推荐面板
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2.5">
              <div className="text-xs font-medium text-[#475569]">推荐业务术语</div>
              {suggestions.terms.map((t, i) => {
                const k = `term-${i}`;
                const adopted = adoptedKeys.has(k);
                return (
                  <div key={k} className="border border-[#E2E8F0] rounded-lg bg-white p-3.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#0F172A]">{t.term}</span>
                      <button
                        type="button"
                        disabled={adopted}
                        onClick={() => handleAdoptTerm(t, k)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-[#BFDBFE] text-[#2563EB] bg-white hover:bg-[#EFF6FF] disabled:opacity-60 cursor-pointer"
                      >
                        {adopted ? (
                          <>
                            <Check className="w-3 h-3 text-[#16A34A]" />
                            已加入待审核
                          </>
                        ) : (
                          '采纳为待审核'
                        )}
                      </button>
                    </div>
                    <p className="text-xs text-[#475569]">{t.definition}</p>
                    <pre className="text-[11px] font-mono text-[#334155] bg-[#F8FAFC] border border-[#E2E8F0] rounded px-2 py-1 overflow-x-auto">
                      {t.sqlFormula}
                    </pre>
                  </div>
                );
              })}
            </div>

            <div className="space-y-2.5">
              <div className="text-xs font-medium text-[#475569]">推荐标准 SQL 示例</div>
              {suggestions.examples.map((ex, i) => {
                const k = `ex-${i}`;
                const adopted = adoptedKeys.has(k);
                return (
                  <div key={k} className="border border-[#E2E8F0] rounded-lg bg-white p-3.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#0F172A]">{ex.question}</span>
                      <button
                        type="button"
                        disabled={adopted}
                        onClick={() => handleAdoptExample(ex, k)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-[#BFDBFE] text-[#2563EB] bg-white hover:bg-[#EFF6FF] disabled:opacity-60 shrink-0 cursor-pointer"
                      >
                        {adopted ? (
                          <>
                            <Check className="w-3 h-3 text-[#16A34A]" />
                            已采纳
                          </>
                        ) : (
                          '采纳入库'
                        )}
                      </button>
                    </div>
                    <pre className="text-[11px] font-mono text-[#334155] bg-[#F8FAFC] border border-[#E2E8F0] rounded px-2 py-1 overflow-x-auto">
                      {ex.sql}
                    </pre>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {subTab === 'glossary' && (
        <div className="border border-[#E2E8F0] rounded-lg bg-white divide-y divide-[#E2E8F0]">
          {glossary.length === 0 ? (
            <div className="p-10 text-center text-sm text-[#64748B]">
              当前数据源暂无业务术语，点击右上角「新增业务术语」定义您的核心指标口径。
            </div>
          ) : (
            glossary.map((term) => (
              <div key={term.id} className="p-5 flex items-start justify-between gap-6">
                <div className="space-y-2 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <BookOpen className="w-4 h-4 text-[#2563EB] shrink-0" />
                    <span className="text-sm font-semibold text-[#0F172A]">{term.term}</span>
                    <span
                      className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full border ${
                        term.status === 'active'
                          ? 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]'
                          : 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]'
                      }`}
                    >
                      {term.status === 'active' ? '已发布' : '待审核'}
                    </span>
                    {term.aliases.length > 0 && (
                      <>
                        <span aria-hidden="true" className="text-[#CBD5E1]">·</span>
                        <span className="text-xs text-[#64748B]">
                          同义词：{term.aliases.join(' / ')}
                        </span>
                      </>
                    )}
                  </div>
                  <p className="text-sm text-[#475569] leading-relaxed">{term.definition}</p>
                  <pre className="text-xs font-mono text-[#0F172A] bg-[#F8FAFC] border border-[#E2E8F0] rounded-md px-3 py-2 overflow-x-auto">
                    {term.sqlFormula}
                  </pre>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleTermStatus(term)}
                    className={`px-2.5 py-1.5 text-[11px] font-medium rounded-md border transition-colors cursor-pointer ${
                      term.status === 'active'
                        ? 'text-[#64748B] border-[#E2E8F0] hover:text-[#0F172A] hover:bg-[#F8FAFC]'
                        : 'text-[#15803D] border-[#BBF7D0] hover:bg-[#F0FDF4]'
                    }`}
                  >
                    {term.status === 'active' ? '撤回' : '发布'}
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditTerm(term)}
                    className="p-2 text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC] rounded-md transition-colors cursor-pointer"
                    title="编辑术语"
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteTerm(term.id)}
                    className="p-2 text-[#64748B] hover:text-[#DC2626] hover:bg-[#FEF2F2] rounded-md transition-colors cursor-pointer"
                    title="删除术语"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {subTab === 'examples' && (
        <div className="space-y-4">
          {examples.length === 0 ? (
            <div className="p-10 text-center border border-[#E2E8F0] rounded-lg bg-white text-sm text-[#64748B]">
              当前数据源暂无标准 SQL 示例，可在问数结果中收藏为待审核示例，或点击右上角手动添加。
            </div>
          ) : (
            examples.map((ex) => (
              <div key={ex.id} className="border border-[#E2E8F0] rounded-lg bg-white overflow-hidden">
                <div className="px-5 py-3.5 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <Code2 className="w-4 h-4 text-[#2563EB] shrink-0" />
                      <h3 className="text-sm font-semibold text-[#0F172A]">{ex.question}</h3>
                      <span
                        className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full border ${
                          ex.status === 'active'
                            ? 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]'
                            : 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]'
                        }`}
                      >
                        {ex.status === 'active' ? '已发布' : '待审核'}
                      </span>
                    </div>
                    <div className="text-xs text-[#64748B] flex flex-wrap items-center gap-2">
                      {ex.tablesUsed.length > 0 && (
                        <span>涉及表：{ex.tablesUsed.join(' / ')}</span>
                      )}
                      {ex.notes && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{ex.notes}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleToggleExampleStatus(ex)}
                      className={`px-2.5 py-1.5 text-[11px] font-medium rounded-md border transition-colors cursor-pointer ${
                        ex.status === 'active'
                          ? 'text-[#64748B] border-[#E2E8F0] hover:text-[#0F172A] hover:bg-white'
                          : 'text-[#15803D] border-[#BBF7D0] hover:bg-[#F0FDF4]'
                      }`}
                    >
                      {ex.status === 'active' ? '撤回' : '发布'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditExample(ex)}
                      className="p-2 text-[#64748B] hover:text-[#0F172A] hover:bg-white rounded-md transition-colors cursor-pointer"
                      title="编辑示例"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteExample(ex.id)}
                      className="p-2 text-[#64748B] hover:text-[#DC2626] hover:bg-[#FEF2F2] rounded-md transition-colors cursor-pointer"
                      title="删除示例"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <pre className="p-4 text-xs font-mono text-[#0F172A] overflow-x-auto leading-relaxed">
                  {ex.sql}
                </pre>
              </div>
            ))
          )}
        </div>
      )}

      {/* Modal: Add/Edit Glossary Term */}
      {editingTerm && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/40 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#0F172A]">
                {editingTerm.id ? '编辑业务术语' : '新增业务术语'}
              </h2>
              <button
                type="button"
                onClick={() => setEditingTerm(null)}
                className="p-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveTerm} className="p-5 space-y-4">
              {errorMsg && (
                <div className="text-xs text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-md p-3">
                  {errorMsg}
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">术语名称 *</label>
                <input
                  type="text"
                  required
                  value={editingTerm.term ?? ''}
                  onChange={(e) => setEditingTerm({ ...editingTerm, term: e.target.value })}
                  placeholder="例如：高潜流失客户"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">
                  业务别名（用逗号或顿号分隔）
                </label>
                <input
                  type="text"
                  value={aliasesInput}
                  onChange={(e) => setAliasesInput(e.target.value)}
                  placeholder="例如：沉睡用户、待召回用户"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">口径说明 *</label>
                <textarea
                  rows={2}
                  required
                  value={editingTerm.definition ?? ''}
                  onChange={(e) => setEditingTerm({ ...editingTerm, definition: e.target.value })}
                  placeholder="清晰描述该业务概念的统计范围与排除条件"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">标准 SQL 表达式 *</label>
                <textarea
                  rows={3}
                  required
                  value={editingTerm.sqlFormula ?? ''}
                  onChange={(e) => setEditingTerm({ ...editingTerm, sqlFormula: e.target.value })}
                  placeholder="例如：SUM(CASE WHEN order_status != 'cancelled' THEN pay_amount ELSE 0 END)"
                  className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingTerm(null)}
                  className="px-4 py-2 text-xs font-medium text-[#475569] hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingTerm}
                  className="px-4 py-2 text-xs font-medium text-[#475569] bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] rounded-lg disabled:opacity-50 cursor-pointer"
                >
                  {savingTerm ? '保存中...' : '保存草稿'}
                </button>
                <button
                  type="button"
                  disabled={savingTerm}
                  onClick={() => saveTerm('active')}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg disabled:opacity-50 cursor-pointer"
                >
                  {savingTerm ? '保存中...' : '保存并发布'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Add/Edit SQL Example */}
      {editingExample && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/40 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#0F172A]">
                {editingExample.id ? '编辑标准 SQL 示例' : '新增标准 SQL 示例'}
              </h2>
              <button
                type="button"
                onClick={() => setEditingExample(null)}
                className="p-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveExample} className="p-5 space-y-4">
              {errorMsg && (
                <div className="text-xs text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-md p-3">
                  {errorMsg}
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">标准自然语言问题 *</label>
                <input
                  type="text"
                  required
                  value={editingExample.question ?? ''}
                  onChange={(e) => setEditingExample({ ...editingExample, question: e.target.value })}
                  placeholder="例如：各城市线级的会员数量及平均消费额"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">标准可执行 SELECT SQL *</label>
                <textarea
                  rows={6}
                  required
                  value={editingExample.sql ?? ''}
                  onChange={(e) => setEditingExample({ ...editingExample, sql: e.target.value })}
                  placeholder="SELECT ..."
                  className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">
                  涉及数据表（可选，逗号分隔，当前库：{tableNames.slice(0, 4).join(', ')}）
                </label>
                <input
                  type="text"
                  value={tablesInput}
                  onChange={(e) => setTablesInput(e.target.value)}
                  placeholder="例如：fact_orders, dim_users"
                  className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">注意事项 / 口径备注</label>
                <input
                  type="text"
                  value={editingExample.notes ?? ''}
                  onChange={(e) => setEditingExample({ ...editingExample, notes: e.target.value })}
                  placeholder="例如：需过滤有效订单状态 paid/completed"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingExample(null)}
                  className="px-4 py-2 text-xs font-medium text-[#475569] hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingExample}
                  className="px-4 py-2 text-xs font-medium text-[#475569] bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] rounded-lg disabled:opacity-50 cursor-pointer"
                >
                  {savingExample ? '保存中...' : '保存草稿'}
                </button>
                <button
                  type="button"
                  disabled={savingExample}
                  onClick={() => saveExample('active')}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg disabled:opacity-50 cursor-pointer"
                >
                  {savingExample ? '保存中...' : '保存并发布'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
