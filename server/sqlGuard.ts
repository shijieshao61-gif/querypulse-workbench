import pkg from 'node-sql-parser';
import type { DbDialect } from '../src/types.ts';

const { Parser } = pkg;
const parser = new Parser();

export interface SqlGuardResult {
  allowed: boolean;
  reason: string;
  referencedTables: string[];
  normalizedSql: string;
}

const DIALECT_MAP: Record<DbDialect, string> = {
  sqlite: 'SQLite',
  postgresql: 'PostgresQL',
  mysql: 'MySQL',
};

const FORBIDDEN_KEYWORDS_REGEX =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|REPLACE|GRANT|REVOKE|ATTACH|DETACH|PRAGMA|VACUUM|COPY|EXEC|EXECUTE|CALL|MERGE|UPSERT|INTO\s+OUTFILE|INTO\s+DUMPFILE|LOAD_FILE|PG_READ_FILE|PG_SLEEP|SLEEP|BENCHMARK|GET_LOCK|RELEASE_LOCK|IS_FREE_LOCK|PG_ADVISORY|PG_TRY_ADVISORY|FOR\s+UPDATE|LOCK\s+IN\s+SHARE\s+MODE)\b/i;

const SYSTEM_TABLES = new Set([
  'sqlite_master',
  'sqlite_schema',
  'sqlite_temp_master',
  'pg_catalog',
  'pg_shadow',
  'pg_authid',
  'pg_user',
  'information_schema',
  'mysql',
  'performance_schema',
  'sys',
]);

function stripTrailingSemicolon(sql: string): string {
  return sql.trim().replace(/;+\s*$/, '');
}

export function validateReadOnlySql(
  rawSql: string,
  dialect: DbDialect,
  blockedTables: string[] = []
): SqlGuardResult {
  const cleaned = stripTrailingSemicolon(rawSql || '');
  if (!cleaned) {
    return {
      allowed: false,
      reason: '生成的 SQL 为空，已拒绝执行。',
      referencedTables: [],
      normalizedSql: '',
    };
  }

  // Strip comments before running keyword pre-check
  const withoutComments = cleaned
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim();

  if (FORBIDDEN_KEYWORDS_REGEX.test(withoutComments)) {
    const match = withoutComments.match(FORBIDDEN_KEYWORDS_REGEX);
    return {
      allowed: false,
      reason: `只读安全拦截：检测到禁止的操作或函数关键字 (${match?.[1] ?? 'WRITE_OP'})，系统仅允许单条 SELECT 查询。`,
      referencedTables: [],
      normalizedSql: cleaned,
    };
  }

  // Reject multi-statement semicolons outside string literals (heuristic + AST check below)
  const parserDb = DIALECT_MAP[dialect];
  let ast: unknown;
  try {
    ast = parser.astify(cleaned, { database: parserDb });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      allowed: false,
      reason: `SQL 语法解析未通过 (${parserDb} AST)：${msg}`,
      referencedTables: [],
      normalizedSql: cleaned,
    };
  }

  if (Array.isArray(ast)) {
    if (ast.length !== 1) {
      return {
        allowed: false,
        reason: `只读安全拦截：检测到 ${ast.length} 条并发语句，已禁止多语句执行以防注入。`,
        referencedTables: [],
        normalizedSql: cleaned,
      };
    }
    ast = ast[0];
  }

  const rootNode = ast as { type?: string } | null;
  if (!rootNode || rootNode.type?.toLowerCase() !== 'select') {
    return {
      allowed: false,
      reason: `只读安全拦截：AST 根节点类型为 "${rootNode?.type ?? 'unknown'}"，仅允许 SELECT 查询语句。`,
      referencedTables: [],
      normalizedSql: cleaned,
    };
  }

  // Extract table references from AST
  let rawTableRefs: string[] = [];
  try {
    rawTableRefs = parser.tableList(cleaned, { database: parserDb });
  } catch {
    rawTableRefs = [];
  }

  // tableList entries look like "select::null::fact_orders" or "select::public::users"
  const referencedTables = Array.from(
    new Set(
      rawTableRefs
        .map((entry) => {
          const parts = entry.split('::');
          const schema = parts[1] && parts[1] !== 'null' ? parts[1] : '';
          const table = parts[2] || '';
          return schema ? `${schema}.${table}` : table;
        })
        .filter(Boolean)
    )
  );

  const blockedSet = new Set(blockedTables.map((t) => t.toLowerCase().trim()));
  for (const fullTable of referencedTables) {
    const lowerFull = fullTable.toLowerCase();
    const shortName = lowerFull.includes('.') ? lowerFull.split('.').pop()! : lowerFull;
    const schemaPart = lowerFull.includes('.') ? lowerFull.split('.')[0] : '';

    if (SYSTEM_TABLES.has(shortName) || SYSTEM_TABLES.has(schemaPart)) {
      return {
        allowed: false,
        reason: `安全策略拦截：禁止直接查询系统元数据表 "${fullTable}"。`,
        referencedTables,
        normalizedSql: cleaned,
      };
    }

    if (blockedSet.has(lowerFull) || blockedSet.has(shortName)) {
      return {
        allowed: false,
        reason: `敏感表访问拦截：表 "${fullTable}" 已被管理员设为受保护敏感表，禁止通过自然语言查询。`,
        referencedTables,
        normalizedSql: cleaned,
      };
    }
  }

  return {
    allowed: true,
    reason: `AST 校验通过：单条只读 SELECT 语句，命中 ${referencedTables.length} 张授权业务表。`,
    referencedTables,
    normalizedSql: cleaned,
  };
}
