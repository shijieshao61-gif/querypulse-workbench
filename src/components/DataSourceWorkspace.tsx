import {
  CheckCircle2,
  Database,
  Edit3,
  Eye,
  Lock,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type { DataSourcePublic, TableSchema } from '../types.ts';
import { DataTable } from './ChartRenderer.tsx';

interface DataSourceWorkspaceProps {
  dataSources: DataSourcePublic[];
  activeDataSource: DataSourcePublic;
  onSelectDataSource: (id: string) => void;
  onRefreshDataSources: () => Promise<void>;
  externalModalOpen: boolean;
  onCloseExternalModal: () => void;
  onOpenExternalModal: () => void;
}

export default function DataSourceWorkspace({
  dataSources,
  activeDataSource,
  onSelectDataSource,
  onRefreshDataSources,
  externalModalOpen,
  onCloseExternalModal,
  onOpenExternalModal,
}: DataSourceWorkspaceProps) {
  const [selectedTableName, setSelectedTableName] = useState<string>(
    activeDataSource.tables[0]?.name ?? ''
  );
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<{
    tableName: string;
    columns: string[];
    rows: Record<string, unknown>[];
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Add / Edit External PG/MySQL form state (default MySQL)
  const [editingDsId, setEditingDsId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [dialect, setDialect] = useState<'postgresql' | 'mysql'>('mysql');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('3306');
  const [databaseName, setDatabaseName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [ssl, setSsl] = useState(false);
  const [uriInput, setUriInput] = useState('');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    tables?: TableSchema[];
  } | null>(null);

  const openEditExternalModal = (ds: DataSourcePublic) => {
    setEditingDsId(ds.id);
    setName(ds.name);
    setDialect(ds.dialect === 'postgresql' ? 'postgresql' : 'mysql');
    setHost(ds.host || '');
    setPort(String(ds.port || (ds.dialect === 'postgresql' ? 5432 : 3306)));
    setDatabaseName(ds.databaseName || '');
    setUsername(ds.username || '');
    setPassword('');
    setSsl(Boolean(ds.ssl));
    setUriInput('');
    setTestResult(null);
    onOpenExternalModal();
  };

  const resetExternalModal = () => {
    setEditingDsId(null);
    setName('');
    setDialect('mysql');
    setHost('');
    setPort('3306');
    setDatabaseName('');
    setUsername('');
    setPassword('');
    setSsl(false);
    setUriInput('');
    setTestResult(null);
    onCloseExternalModal();
  };

  const handleParseUri = (rawUri: string) => {
    setUriInput(rawUri);
    const trimmed = rawUri.trim();
    if (!trimmed.includes('://')) return;
    try {
      const parsed = new URL(trimmed);
      const proto = parsed.protocol.replace(':', '').toLowerCase();
      if (proto === 'mysql' || proto === 'mysql2') {
        setDialect('mysql');
        setPort(parsed.port || '3306');
      } else if (proto === 'postgres' || proto === 'postgresql') {
        setDialect('postgresql');
        setPort(parsed.port || '5432');
      } else {
        return;
      }
      if (parsed.hostname) setHost(parsed.hostname);
      if (parsed.username) setUsername(decodeURIComponent(parsed.username));
      if (parsed.password) setPassword(decodeURIComponent(parsed.password));
      const dbPath = parsed.pathname.replace(/^\//, '');
      if (dbPath) {
        setDatabaseName(dbPath);
        if (!name) setName(`${dbPath}（${proto === 'mysql' || proto === 'mysql2' ? 'MySQL' : 'PG'}直连）`);
      }
      const sslParam = parsed.searchParams.get('ssl') || parsed.searchParams.get('sslmode');
      if (sslParam && sslParam !== 'false' && sslParam !== 'disable') {
        setSsl(true);
      }
    } catch {
      // Ignore partial URL while user is typing
    }
  };

  const activeTable =
    activeDataSource.tables.find((t) => t.name === selectedTableName) ??
    activeDataSource.tables[0];

  const handleToggleBlockedTable = async (tableName: string) => {
    const isBlocked = activeDataSource.blockedTables.includes(tableName);
    const nextBlocked = isBlocked
      ? activeDataSource.blockedTables.filter((t) => t !== tableName)
      : [...activeDataSource.blockedTables, tableName];

    await fetch(`/api/datasources/${activeDataSource.id}/blocked-tables`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockedTables: nextBlocked }),
    });
    await onRefreshDataSources();
  };

  const handleSyncSchema = async (id: string) => {
    setSyncingId(id);
    try {
      await fetch(`/api/datasources/${id}/sync`, { method: 'POST' });
      await onRefreshDataSources();
    } finally {
      setSyncingId(null);
    }
  };

  const handleDeleteDs = async (id: string) => {
    if (
      !window.confirm('删除数据源会同时清除其术语、SQL 示例和问数历史，且无法恢复。确认继续？')
    ) {
      return;
    }
    const res = await fetch(`/api/datasources/${id}`, { method: 'DELETE' });
    if (res.ok) {
      await onRefreshDataSources();
    }
  };

  const handlePreviewTable = async (tableName: string) => {
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewData(null);
    try {
      const res = await fetch(
        `/api/datasources/${activeDataSource.id}/tables/${encodeURIComponent(tableName)}/preview`
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '预览失败');
      setPreviewData({
        tableName,
        columns: data.columns ?? [],
        rows: data.rows ?? [],
      });
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : '预览样本数据失败');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/datasources/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dialect,
          host,
          port: Number(port) || (dialect === 'postgresql' ? 5432 : 3306),
          databaseName,
          username,
          password,
          ssl,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '连接失败');
      setTestResult({
        ok: true,
        message: `连接成功，已自动识别 ${data.tableCount} 张数据表结构。`,
        tables: data.tables,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : '连接测试失败',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleCreateOrUpdateDataSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setTestResult(null);
    try {
      const endpoint = editingDsId ? `/api/datasources/${editingDsId}` : '/api/datasources';
      const method = editingDsId ? 'PUT' : 'POST';
      const res = await fetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          dialect,
          host,
          port: Number(port) || (dialect === 'postgresql' ? 5432 : 3306),
          databaseName,
          username,
          password,
          ssl,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存失败');
      await onRefreshDataSources();
      onSelectDataSource(data.dataSource.id);
      resetExternalModal();
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : '保存并接入失败',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-6 py-8 space-y-8">
      {/* Data Source List */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E2E8F0] pb-4">
          <div>
            <h1 className="text-xl font-semibold text-[#0F172A]">数据源连接与表结构管理</h1>
            <p className="mt-1 text-sm text-[#475569]">
              开箱内置电商零售业务沙箱库，同时支持连接真实 PostgreSQL / MySQL 业务库并配置敏感受控表。
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenExternalModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            接入外部 PG / MySQL
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {dataSources.map((ds) => {
            const isActive = ds.id === activeDataSource.id;
            return (
              <div
                key={ds.id}
                className={`border rounded-lg p-4 bg-white transition-colors ${
                  isActive ? 'border-[#2563EB]' : 'border-[#E2E8F0] hover:border-[#CBD5E1]'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Database className="w-4 h-4 text-[#2563EB] shrink-0" />
                      <h3 className="text-sm font-semibold text-[#0F172A] truncate">{ds.name}</h3>
                    </div>
                    <div className="mt-1.5 text-xs text-[#64748B] flex flex-wrap items-center gap-2">
                      <span className="font-mono uppercase">{ds.dialect}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{ds.tables.length} 张表</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{ds.blockedTables.length} 张受控禁用表</span>
                      {ds.host && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono truncate max-w-[160px]">{ds.host}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!isActive ? (
                      <button
                        type="button"
                        onClick={() => onSelectDataSource(ds.id)}
                        className="px-3 py-1.5 text-xs font-medium text-[#2563EB] hover:bg-[#EFF6FF] border border-[#BFDBFE] rounded-md cursor-pointer"
                      >
                        切换使用
                      </button>
                    ) : (
                      <span className="text-xs font-medium text-[#16A34A] px-2 py-1">
                        当前使用中
                      </span>
                    )}
                    {!ds.isBuiltIn && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditExternalModal(ds)}
                          className="p-1.5 text-[#64748B] hover:text-[#0F172A] border border-[#E2E8F0] rounded-md cursor-pointer"
                          title="编辑连接配置"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSyncSchema(ds.id)}
                          disabled={syncingId === ds.id}
                          className="p-1.5 text-[#64748B] hover:text-[#0F172A] border border-[#E2E8F0] rounded-md cursor-pointer"
                          title="重新同步 Schema"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${syncingId === ds.id ? 'animate-spin' : ''}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteDs(ds.id)}
                          className="p-1.5 text-[#64748B] hover:text-[#DC2626] border border-[#E2E8F0] rounded-md cursor-pointer"
                          title="删除连接"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Table Schema Inspector */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-[#0F172A]">
            表结构与敏感受控策略 · {activeDataSource.name}
          </h2>
          <span className="text-xs text-[#64748B]">
            标记为「受控禁用」的表将被 AST 安全网关彻底拦截，无法通过自然语言查询
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 border border-[#E2E8F0] rounded-lg bg-white overflow-hidden">
          {/* Table List */}
          <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-[#E2E8F0] divide-y divide-[#F1F5F9]">
            {activeDataSource.tables.map((t) => {
              const isSelected = activeTable?.name === t.name;
              const isBlocked = activeDataSource.blockedTables.includes(t.name);
              return (
                <button
                  key={t.name}
                  type="button"
                  onClick={() => {
                    setSelectedTableName(t.name);
                    setPreviewData(null);
                    setPreviewError(null);
                  }}
                  className={`w-full px-4 py-3 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                    isSelected ? 'bg-[#F8FAFC]' : 'hover:bg-[#F8FAFC]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {isBlocked && <Lock className="w-3.5 h-3.5 text-[#DC2626] shrink-0" />}
                      <span
                        className={`text-xs font-mono font-medium truncate ${
                          isSelected ? 'text-[#2563EB]' : 'text-[#0F172A]'
                        }`}
                      >
                        {t.name}
                      </span>
                    </div>
                    {t.comment && (
                      <div className="text-[11px] text-[#64748B] truncate mt-0.5">{t.comment}</div>
                    )}
                  </div>
                  <span className="text-[11px] font-mono text-[#94A3B8] tabular-nums shrink-0">
                    {t.rowCount !== undefined ? `${t.rowCount}行` : `${t.columns.length}列`}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Selected Table Detail */}
          <div className="lg:col-span-8 p-5 space-y-4">
            {activeTable ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E2E8F0]">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-[#0F172A]">
                        {activeTable.name}
                      </span>
                      {activeDataSource.blockedTables.includes(activeTable.name) && (
                        <span className="text-xs font-medium text-[#DC2626] inline-flex items-center gap-1">
                          <Shield className="w-3.5 h-3.5" />
                          受控禁用表
                        </span>
                      )}
                    </div>
                    {activeTable.comment && (
                      <p className="text-xs text-[#64748B] mt-1">{activeTable.comment}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleToggleBlockedTable(activeTable.name)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-md transition-colors cursor-pointer ${
                        activeDataSource.blockedTables.includes(activeTable.name)
                          ? 'text-[#16A34A] border-[#BBF7D0] hover:bg-[#F0FDF4]'
                          : 'text-[#DC2626] border-[#FECACA] hover:bg-[#FEF2F2]'
                      }`}
                    >
                      {activeDataSource.blockedTables.includes(activeTable.name) ? (
                        <>
                          <Unlock className="w-3.5 h-3.5" />
                          解除禁用
                        </>
                      ) : (
                        <>
                          <Lock className="w-3.5 h-3.5" />
                          设为敏感受控表
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => handlePreviewTable(activeTable.name)}
                      disabled={previewLoading}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#334155] border border-[#E2E8F0] hover:bg-[#F8FAFC] rounded-md cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      {previewLoading ? '读取中...' : '预览样本数据'}
                    </button>
                  </div>
                </div>

                {previewError && (
                  <div className="text-xs text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-md p-3">
                    {previewError}
                  </div>
                )}

                {previewData && previewData.tableName === activeTable.name && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-[#475569]">
                      前 {previewData.rows.length} 行真实样本预览
                    </div>
                    <DataTable columns={previewData.columns} rows={previewData.rows} />
                  </div>
                )}

                <div className="overflow-x-auto border border-[#E2E8F0] rounded-md">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
                        <th className="px-3 py-2 font-medium">字段名</th>
                        <th className="px-3 py-2 font-medium">数据类型</th>
                        <th className="px-3 py-2 font-medium">业务注释</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F5F9]">
                      {activeTable.columns.map((col) => (
                        <tr key={col.name}>
                          <td className="px-3 py-2 font-mono text-[#0F172A] whitespace-nowrap">
                            {col.name}
                            {col.isPrimaryKey && (
                              <span className="ml-1.5 text-[10px] text-[#2563EB] font-semibold">
                                PK
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-[#64748B] whitespace-nowrap">
                            {col.type}
                          </td>
                          <td className="px-3 py-2 text-[#475569]">
                            {col.comment || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <div className="py-12 text-center text-sm text-[#64748B]">
                暂无表结构信息
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Modal: Connect / Edit External PostgreSQL / MySQL */}
      {externalModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/40 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#0F172A]">
                {editingDsId ? '编辑外部数据库连接' : '接入外部 PostgreSQL / MySQL'}
              </h2>
              <button
                type="button"
                onClick={resetExternalModal}
                className="p-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateOrUpdateDataSource} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">
                  快速粘贴连接串自动填充（可选）
                </label>
                <input
                  type="text"
                  value={uriInput}
                  onChange={(e) => handleParseUri(e.target.value)}
                  placeholder="mysql://user:password@host:3306/database_name"
                  className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg bg-[#F8FAFC] focus:bg-white focus:outline-none focus:border-[#2563EB]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">连接显示名称 *</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：我的业务库（MySQL 只读从库）"
                  className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1.5">数据库类型 *</label>
                  <select
                    value={dialect}
                    onChange={(e) => {
                      const next = e.target.value as 'postgresql' | 'mysql';
                      setDialect(next);
                      setPort(next === 'postgresql' ? '5432' : '3306');
                    }}
                    className="w-full px-3 py-2 text-sm border border-[#E2E8F0] rounded-lg bg-white focus:outline-none focus:border-[#2563EB]"
                  >
                    <option value="mysql">MySQL</option>
                    <option value="postgresql">PostgreSQL</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1.5">端口 *</label>
                  <input
                    type="number"
                    required
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1.5">主机地址 Host *</label>
                  <input
                    type="text"
                    required
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder="rm-xxx.mysql.rds.aliyuncs.com"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1.5">数据库名称 *</label>
                  <input
                    type="text"
                    required
                    value={databaseName}
                    onChange={(e) => setDatabaseName(e.target.value)}
                    placeholder="my_business_db"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1.5">只读用户名 *</label>
                  <input
                    type="text"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="readonly_user"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1.5">
                    密码{editingDsId ? '（留空保持原密码不变）' : ''}
                  </label>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={editingDsId ? '留空不修改' : '••••••••'}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E2E8F0] rounded-lg focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-[#475569] cursor-pointer">
                <input
                  type="checkbox"
                  checked={ssl}
                  onChange={(e) => setSsl(e.target.checked)}
                  className="rounded border-[#CBD5E1]"
                />
                启用 SSL / TLS 加密连接（云数据库 RDS 推荐勾选）
              </label>

              <p className="text-[11px] text-[#64748B] leading-relaxed">
                提示：系统运行在云端环境中，请确保目标 MySQL 地址可公网或穿透访问，并建议使用仅具备 SELECT 权限的只读账号。
              </p>

              {testResult && (
                <div
                  className={`text-xs rounded-lg p-3 border space-y-1.5 ${
                    testResult.ok
                      ? 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]'
                      : 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-medium">
                    {testResult.ok && <CheckCircle2 className="w-4 h-4 shrink-0" />}
                    <span>{testResult.message}</span>
                  </div>
                  {testResult.ok && testResult.tables && testResult.tables.length > 0 && (
                    <div className="text-[11px] font-mono text-[#166534] truncate">
                      已识别表：{testResult.tables.slice(0, 6).map((t) => t.name).join(' · ')}
                      {testResult.tables.length > 6 ? ` 等共 ${testResult.tables.length} 张` : ''}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testing || !host || !databaseName || !username}
                  className="px-3.5 py-2 text-xs font-medium text-[#334155] border border-[#E2E8F0] hover:bg-[#F8FAFC] rounded-lg disabled:opacity-50 cursor-pointer"
                >
                  {testing ? '连接测试中...' : '测试连接并探测表'}
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={resetExternalModal}
                    className="px-4 py-2 text-xs font-medium text-[#475569] hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg disabled:opacity-50 cursor-pointer"
                  >
                    {saving ? '连接并保存...' : '保存并接入'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
