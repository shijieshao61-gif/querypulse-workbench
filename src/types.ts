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

export interface QueryResultPayload {
  id: string;
  dataSourceId: string;
  question: string;
  status: 'success' | 'blocked' | 'error';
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
