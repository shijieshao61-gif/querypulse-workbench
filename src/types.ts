export type DbDialect = 'sqlite' | 'postgresql' | 'mysql';
export type CalibrationStatus = 'draft' | 'active';

export interface ColumnSchema {
  name: string;
  type: string;
  comment?: string;
  isPrimaryKey?: boolean;
  nullable?: boolean;
}

export interface TableSchema {
  name: string;
  comment?: string;
  rowCount?: number;
  columns: ColumnSchema[];
}

export interface DataSourcePublic {
  id: string;
  name: string;
  dialect: DbDialect;
  isBuiltIn: boolean;
  host?: string;
  port?: number;
  databaseName?: string;
  username?: string;
  hasPassword?: boolean;
  ssl?: boolean;
  blockedTables: string[];
  tables: TableSchema[];
  lastSyncedAt: string;
  createdAt: string;
}

export interface DataSourceCreatePayload {
  name: string;
  dialect: 'postgresql' | 'mysql';
  host: string;
  port: number;
  databaseName: string;
  username: string;
  password: string;
  ssl?: boolean;
  blockedTables?: string[];
}

export interface GlossaryTerm {
  id: string;
  dataSourceId: string;
  term: string;
  aliases: string[];
  definition: string;
  sqlFormula: string;
  status: CalibrationStatus;
  updatedAt: string;
}

export interface SqlExample {
  id: string;
  dataSourceId: string;
  question: string;
  sql: string;
  tablesUsed: string[];
  notes?: string;
  status: CalibrationStatus;
  updatedAt: string;
}

export type ChartType = 'bar' | 'line' | 'pie' | 'kpi' | 'table';

export interface ChartConfig {
  xKey: string;
  yKeys: string[];
  title: string;
  valueUnit?: string;
}

export interface SqlAttemptTrace {
  attempt: number;
  sql: string;
  astPassed: boolean;
  astMessage: string;
  executionSuccess: boolean;
  errorMessage?: string;
  durationMs: number;
}

export interface RetrievalTrace {
  matchedTables: Array<{ name: string; comment?: string; score: number; reason: string }>;
  recalledTerms: Array<{ id: string; term: string; sqlFormula: string; score: number }>;
  recalledExamples: Array<{ id: string; question: string; sql: string; score: number }>;
}

export interface QueryTrace {
  retrieval: RetrievalTrace;
  reasoning: string;
  attempts: SqlAttemptTrace[];
  selfCorrectionCount: number;
  securityStatus: 'passed' | 'blocked';
  securityDetail: string;
  blockReason?: 'model_refusal' | 'sql_guard';
  totalDurationMs: number;
}

/** 系统向用户发起的反问澄清 */
export interface ClarificationRequest {
  /** 反问的问题（简短中文） */
  question: string;
  /** 为什么要问 */
  reason: string;
  /** 2~4 个可直接点击的候选答案 */
  options: string[];
}

/** 用户对上一轮反问的回应 */
export interface ClarificationHandling {
  /** 系统上一轮反问的问题 */
  question: string;
  /** 用户选择的选项或自己输入的文字（跳过时为空） */
  answer?: string;
  /** 用户选择了“不用问，直接查” */
  skipped?: boolean;
}

/** 常用问题（固定查询）的展示信息 */
export interface FixedQuestionInfo {
  id: string;
  question: string;
}

/** 命中的固定查询信息 */
export interface FixedQueryMatch {
  id: string;
  question: string;
}

export interface QueryResultPayload {
  id: string;
  dataSourceId: string;
  question: string;
  status: 'success' | 'blocked' | 'error' | 'clarify';
  errorMessage?: string;
  finalSql: string;
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  chartType: ChartType;
  chartConfig: ChartConfig;
  summary: string;
  trace: QueryTrace;
  createdAt: string;
  /** status === 'clarify' 时存在：等待用户确认 */
  clarification?: ClarificationRequest;
  /** 本次查询是基于用户的澄清回答（或跳过）进行的 */
  clarifyHandling?: ClarificationHandling;
  /** 命中常用问题固定查询时存在（此时未调用大模型） */
  fixedQuery?: FixedQueryMatch;
}

export interface QueryHistoryItem {
  id: string;
  dataSourceId: string;
  question: string;
  status: 'success' | 'blocked' | 'error';
  finalSql: string;
  chartType: ChartType;
  summary: string;
  rowCount: number;
  selfCorrectionCount: number;
  totalDurationMs: number;
  createdAt: string;
  fullResult?: QueryResultPayload;
}
