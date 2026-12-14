import type { SqlAttemptTrace } from '../src/types.ts';

/** Normalize SQL for comparing whether a retry actually produced a different query. */
export function normalizeSqlForComparison(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/;+\s*$/, '')
    .trim()
    .toLowerCase();
}

/**
 * Count successful self-corrections only when a retry actually changed the SQL.
 * Empty-result probes that regenerate the identical SQL are not "repairs".
 */
export function countEffectiveRepairs(
  attempts: Pick<SqlAttemptTrace, 'sql'>[],
  finalStatus: 'success' | 'blocked' | 'error'
): number {
  if (finalStatus !== 'success' || attempts.length < 2) return 0;

  let effectiveChanges = 0;
  let previousSql = normalizeSqlForComparison(attempts[0]?.sql ?? '');

  for (let index = 1; index < attempts.length; index += 1) {
    const currentSql = normalizeSqlForComparison(attempts[index]?.sql ?? '');
    if (currentSql && currentSql !== previousSql) {
      effectiveChanges += 1;
      previousSql = currentSql;
    }
  }

  return effectiveChanges;
}

export function isBlankResult(rows: Record<string, unknown>[]): boolean {
  if (rows.length === 0) return true;
  return rows.every((row) => Object.values(row).every((value) => value === null || value === undefined));
}

export function hasEffectiveData(rows: Record<string, unknown>[]): boolean {
  return !isBlankResult(rows);
}

export function buildNoDataSummary(reasoning?: string): string {
  const detail = reasoning?.trim();
  if (detail) {
    return `本次查询未返回有效数据。${detail}`;
  }
  return '本次查询未返回有效数据。请检查筛选条件，或确认当前数据源是否覆盖所问时间范围。';
}

