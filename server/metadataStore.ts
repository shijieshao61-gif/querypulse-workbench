import fs from 'fs';
import path from 'path';
import initSqlJs, { type Database } from 'sql.js';
import type {
  CalibrationStatus,
  ChartType,
  DataSourceCreatePayload,
  DataSourcePublic,
  DbDialect,
  GlossaryTerm,
  QueryHistoryItem,
  QueryResultPayload,
  SqlExample,
  TableSchema,
} from '../src/types.ts';
import { getSandboxSchemaWithCounts } from './sandboxDb.ts';
import { countEffectiveRepairs, hasEffectiveData } from './querySignals.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const METADATA_DB_PATH = path.join(DATA_DIR, 'metadata_store.sqlite');

export interface DataSourceRecord extends DataSourcePublic {
  password?: string;
}

let metaDb: Database | null = null;

function persistMetaDb(): void {
  if (!metaDb) return;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const exported = metaDb.export();
  fs.writeFileSync(METADATA_DB_PATH, Buffer.from(exported));
}

function nowIso(): string {
  return new Date().toISOString();
}

function seedInitialMetadata(db: Database, sandboxTables: TableSchema[]): void {
  const now = nowIso();

  // 1. Built-in E-Commerce Sandbox Data Source
  db.run(
    `INSERT INTO data_sources (id, name, dialect, is_built_in, host, port, database_name, username, password, ssl, blocked_tables, tables_json, last_synced_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      'sandbox-ecommerce',
      '电商零售业务沙箱库（内置）',
      'sqlite',
      1,
      null,
      null,
      'sandbox_ecommerce.sqlite',
      null,
      null,
      0,
      JSON.stringify(['sec_user_credentials']),
      JSON.stringify(sandboxTables),
      now,
      now,
    ]
  );

  // 2. Golden Business Glossary Terms
  const seedGlossary: Array<Omit<GlossaryTerm, 'updatedAt' | 'status'>> = [
    {
      id: 'term-gmv',
      dataSourceId: 'sandbox-ecommerce',
      term: 'GMV（成交总额）',
      aliases: ['成交额', '销售额', '流水', '总成交金额'],
      definition: '统计周期内所有非取消订单的实付金额总和（含已支付、已完成和后续退款订单，不含已取消订单）。',
      sqlFormula: "SUM(CASE WHEN fact_orders.order_status != 'cancelled' THEN fact_orders.pay_amount ELSE 0 END)",
    },
    {
      id: 'term-net-gmv',
      dataSourceId: 'sandbox-ecommerce',
      term: '净成交额（Net GMV）',
      aliases: ['净销售额', '扣除退款后销售额', '实际净收入'],
      definition: '非取消订单的实付金额减去已审核通过的退款金额。',
      sqlFormula: "SUM(CASE WHEN o.order_status != 'cancelled' THEN o.pay_amount ELSE 0 END) - COALESCE(SUM(CASE WHEN r.refund_status = 'approved' THEN r.refund_amount ELSE 0 END), 0)",
    },
    {
      id: 'term-valid-order',
      dataSourceId: 'sandbox-ecommerce',
      term: '有效订单',
      aliases: ['成交订单', '已支付订单'],
      definition: "已成功支付且未被取消或全额退款的订单，即 order_status IN ('paid', 'completed')。",
      sqlFormula: "fact_orders.order_status IN ('paid', 'completed')",
    },
    {
      id: 'term-repurchase-rate',
      dataSourceId: 'sandbox-ecommerce',
      term: '复购率',
      aliases: ['回头客比例', '二次购买率', '用户复购率'],
      definition: '统计周期内有两次及以上有效订单（paid/completed）的下单用户数，占同期所有有效下单用户总数的百分比。',
      sqlFormula: "ROUND(100.0 * COUNT(DISTINCT CASE WHEN order_cnt >= 2 THEN user_id END) / NULLIF(COUNT(DISTINCT user_id), 0), 2)",
    },
    {
      id: 'term-aov',
      dataSourceId: 'sandbox-ecommerce',
      term: '客单价（AOV）',
      aliases: ['平均订单金额', '笔单价', '单均金额'],
      definition: '有效订单的总实付金额除以有效订单总数。',
      sqlFormula: "ROUND(SUM(pay_amount) / NULLIF(COUNT(DISTINCT order_id), 0), 2)",
    },
    {
      id: 'term-gross-profit',
      dataSourceId: 'sandbox-ecommerce',
      term: '商品毛利与毛利率',
      aliases: ['毛利润', '利润率', '毛利'],
      definition: '商品明细实付小计金额减去（购买件数 × 商品采购成本 unit cost_price）；毛利率 = 毛利 / 实付小计 × 100%。',
      sqlFormula: "SUM(oi.item_amount - oi.quantity * p.cost_price)",
    },
    {
      id: 'term-refund-rate',
      dataSourceId: 'sandbox-ecommerce',
      term: '退款率',
      aliases: ['售后率', '退货率'],
      definition: '发生已审核退款的订单数占非取消总订单数的百分比（或退款金额占 GMV 百分比，默认按订单数口径）。',
      sqlFormula: "ROUND(100.0 * COUNT(DISTINCT r.order_id) / NULLIF(COUNT(DISTINCT o.order_id), 0), 2)",
    },
    {
      id: 'term-high-value-member',
      dataSourceId: 'sandbox-ecommerce',
      term: '高价值会员',
      aliases: ['VIP用户', '核心会员', '高阶会员'],
      definition: "会员等级为金卡或黑卡的注册用户，即 dim_users.member_level IN ('金卡', '黑卡')。",
      sqlFormula: "dim_users.member_level IN ('金卡', '黑卡')",
    },
  ];

  for (const t of seedGlossary) {
    db.run(
      `INSERT INTO glossary_terms (id, data_source_id, term, aliases_json, definition, sql_formula, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [t.id, t.dataSourceId, t.term, JSON.stringify(t.aliases), t.definition, t.sqlFormula, now]
    );
  }

  // 3. Golden Standard SQL Examples (Few-Shot Calibration)
  const seedExamples: Array<Omit<SqlExample, 'updatedAt' | 'status'>> = [
    {
      id: 'ex-monthly-gmv',
      dataSourceId: 'sandbox-ecommerce',
      question: '最近6个月每月的 GMV、有效订单数和客单价趋势是什么？',
      sql: `SELECT
  strftime('%Y-%m', created_at) AS month,
  ROUND(SUM(CASE WHEN order_status != 'cancelled' THEN pay_amount ELSE 0 END), 2) AS gmv,
  COUNT(CASE WHEN order_status IN ('paid', 'completed') THEN 1 END) AS valid_orders,
  ROUND(
    SUM(CASE WHEN order_status IN ('paid', 'completed') THEN pay_amount ELSE 0 END) /
    NULLIF(COUNT(CASE WHEN order_status IN ('paid', 'completed') THEN 1 END), 0),
    2
  ) AS aov
FROM fact_orders
GROUP BY strftime('%Y-%m', created_at)
ORDER BY month ASC`,
      tablesUsed: ['fact_orders'],
      notes: '标准月度 GMV 与客单价口径：GMV 排除 cancelled，AOV 按 paid/completed 有效订单计算。',
    },
    {
      id: 'ex-category-sales',
      dataSourceId: 'sandbox-ecommerce',
      question: '各商品一级类目的有效销售额、毛利额和毛利率排名如何？',
      sql: `SELECT
  p.category AS category,
  ROUND(SUM(oi.item_amount), 2) AS sales_amount,
  ROUND(SUM(oi.item_amount - oi.quantity * p.cost_price), 2) AS gross_profit,
  ROUND(100.0 * SUM(oi.item_amount - oi.quantity * p.cost_price) / NULLIF(SUM(oi.item_amount), 0), 2) AS gross_margin_pct
FROM fact_order_items oi
JOIN fact_orders o ON oi.order_id = o.order_id
JOIN dim_products p ON oi.product_id = p.product_id
WHERE o.order_status IN ('paid', 'completed')
GROUP BY p.category
ORDER BY sales_amount DESC`,
      tablesUsed: ['fact_order_items', 'fact_orders', 'dim_products'],
      notes: '类目销售必须通过 fact_order_items 关联 fact_orders 过滤有效订单状态。',
    },
    {
      id: 'ex-repurchase-monthly',
      dataSourceId: 'sandbox-ecommerce',
      question: '最近几个月每月的用户复购率是多少？',
      sql: `WITH user_monthly_orders AS (
  SELECT
    strftime('%Y-%m', created_at) AS month,
    user_id,
    COUNT(DISTINCT order_id) AS order_cnt
  FROM fact_orders
  WHERE order_status IN ('paid', 'completed')
  GROUP BY strftime('%Y-%m', created_at), user_id
)
SELECT
  month,
  COUNT(DISTINCT user_id) AS active_buyers,
  COUNT(DISTINCT CASE WHEN order_cnt >= 2 THEN user_id END) AS repeat_buyers,
  ROUND(100.0 * COUNT(DISTINCT CASE WHEN order_cnt >= 2 THEN user_id END) / NULLIF(COUNT(DISTINCT user_id), 0), 2) AS repurchase_rate_pct
FROM user_monthly_orders
GROUP BY month
ORDER BY month ASC`,
      tablesUsed: ['fact_orders'],
      notes: '使用 CTE 先按月聚合每用户的有效订单数，再计算 order_cnt >= 2 的占比。',
    },
    {
      id: 'ex-channel-aov',
      dataSourceId: 'sandbox-ecommerce',
      question: '不同获客渠道的用户成交人数、有效订单数和客单价对比',
      sql: `SELECT
  u.channel AS acquisition_channel,
  COUNT(DISTINCT o.user_id) AS paying_users,
  COUNT(DISTINCT o.order_id) AS valid_orders,
  ROUND(SUM(o.pay_amount), 2) AS total_sales,
  ROUND(SUM(o.pay_amount) / NULLIF(COUNT(DISTINCT o.order_id), 0), 2) AS aov
FROM fact_orders o
JOIN dim_users u ON o.user_id = u.user_id
WHERE o.order_status IN ('paid', 'completed')
GROUP BY u.channel
ORDER BY total_sales DESC`,
      tablesUsed: ['fact_orders', 'dim_users'],
      notes: '区分获客渠道(dim_users.channel)与下单终端(fact_orders.order_channel)。',
    },
    {
      id: 'ex-refund-reason',
      dataSourceId: 'sandbox-ecommerce',
      question: '各退款原因的退款单数和退款总金额分布如何？',
      sql: `SELECT
  refund_reason,
  COUNT(*) AS refund_count,
  ROUND(SUM(refund_amount), 2) AS total_refund_amount
FROM fact_refunds
WHERE refund_status = 'approved'
GROUP BY refund_reason
ORDER BY total_refund_amount DESC`,
      tablesUsed: ['fact_refunds'],
      notes: '退款分析默认筛选 refund_status = approved。',
    },
    {
      id: 'ex-top-products',
      dataSourceId: 'sandbox-ecommerce',
      question: '销售额排名前 10 的热销商品是哪些？',
      sql: `SELECT
  p.product_name,
  p.category,
  p.brand,
  SUM(oi.quantity) AS total_qty,
  ROUND(SUM(oi.item_amount), 2) AS total_sales
FROM fact_order_items oi
JOIN fact_orders o ON oi.order_id = o.order_id
JOIN dim_products p ON oi.product_id = p.product_id
WHERE o.order_status IN ('paid', 'completed')
GROUP BY p.product_id, p.product_name, p.category, p.brand
ORDER BY total_sales DESC
LIMIT 10`,
      tablesUsed: ['fact_order_items', 'fact_orders', 'dim_products'],
      notes: '热销商品排行按有效订单汇总销量与销售额并取前10。',
    },
  ];

  for (const ex of seedExamples) {
    db.run(
      `INSERT INTO sql_examples (id, data_source_id, question, sql_text, tables_used_json, notes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [ex.id, ex.dataSourceId, ex.question, ex.sql, JSON.stringify(ex.tablesUsed), ex.notes ?? '', now]
    );
  }
}

function ensureCalibrationStatusColumns(db: Database): void {
  for (const table of ['glossary_terms', 'sql_examples']) {
    const result = db.exec(`PRAGMA table_info(${table})`);
    if (!result.length) continue;
    const columns = result[0].values.map((row) => String(row[1]));
    if (!columns.includes('status')) {
      db.run(`ALTER TABLE ${table} ADD COLUMN status TEXT NOT NULL DEFAULT 'active'`);
    }
  }
}

export async function getMetaDb(): Promise<Database> {
  if (metaDb) return metaDb;

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  const SQL = await initSqlJs();
  const sandboxTables = await getSandboxSchemaWithCounts();

  if (fs.existsSync(METADATA_DB_PATH)) {
    const buf = fs.readFileSync(METADATA_DB_PATH);
    metaDb = new SQL.Database(buf);
    ensureCalibrationStatusColumns(metaDb);
    // Keep built-in sandbox table row counts fresh on boot
    metaDb.run(
      `UPDATE data_sources SET tables_json = ?, last_synced_at = ? WHERE id = ?`,
      [JSON.stringify(sandboxTables), nowIso(), 'sandbox-ecommerce']
    );
    persistMetaDb();
  } else {
    metaDb = new SQL.Database();
    metaDb.exec(`
      CREATE TABLE data_sources (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        dialect TEXT NOT NULL,
        is_built_in INTEGER NOT NULL DEFAULT 0,
        host TEXT,
        port INTEGER,
        database_name TEXT,
        username TEXT,
        password TEXT,
        ssl INTEGER NOT NULL DEFAULT 0,
        blocked_tables TEXT NOT NULL DEFAULT '[]',
        tables_json TEXT NOT NULL DEFAULT '[]',
        last_synced_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE glossary_terms (
        id TEXT PRIMARY KEY,
        data_source_id TEXT NOT NULL,
        term TEXT NOT NULL,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        definition TEXT NOT NULL,
        sql_formula TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE sql_examples (
        id TEXT PRIMARY KEY,
        data_source_id TEXT NOT NULL,
        question TEXT NOT NULL,
        sql_text TEXT NOT NULL,
        tables_used_json TEXT NOT NULL DEFAULT '[]',
        notes TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE query_history (
        id TEXT PRIMARY KEY,
        data_source_id TEXT NOT NULL,
        question TEXT NOT NULL,
        status TEXT NOT NULL,
        final_sql TEXT NOT NULL,
        chart_type TEXT NOT NULL,
        summary TEXT NOT NULL,
        row_count INTEGER NOT NULL DEFAULT 0,
        self_correction_count INTEGER NOT NULL DEFAULT 0,
        total_duration_ms INTEGER NOT NULL DEFAULT 0,
        full_result_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    seedInitialMetadata(metaDb, sandboxTables);
    persistMetaDb();
  }

  return metaDb;
}

function mapDataSourceRow(cols: string[], row: unknown[], includeSecret = false): DataSourceRecord {
  const obj: Record<string, unknown> = {};
  cols.forEach((c, idx) => {
    obj[c] = row[idx];
  });

  const record: DataSourceRecord = {
    id: String(obj.id),
    name: String(obj.name),
    dialect: String(obj.dialect) as DbDialect,
    isBuiltIn: Number(obj.is_built_in) === 1,
    host: obj.host ? String(obj.host) : undefined,
    port: obj.port ? Number(obj.port) : undefined,
    databaseName: obj.database_name ? String(obj.database_name) : undefined,
    username: obj.username ? String(obj.username) : undefined,
    hasPassword: Boolean(obj.password),
    ssl: Number(obj.ssl) === 1,
    blockedTables: JSON.parse(String(obj.blocked_tables || '[]')),
    tables: JSON.parse(String(obj.tables_json || '[]')),
    lastSyncedAt: String(obj.last_synced_at),
    createdAt: String(obj.created_at),
  };

  if (includeSecret && obj.password) {
    record.password = String(obj.password);
  }

  return record;
}

export async function listDataSources(): Promise<DataSourcePublic[]> {
  const db = await getMetaDb();
  const res = db.exec(`SELECT * FROM data_sources ORDER BY is_built_in DESC, created_at DESC`);
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map((row) => mapDataSourceRow(columns, row, false));
}

export async function getDataSourceById(id: string, includeSecret = false): Promise<DataSourceRecord | null> {
  const db = await getMetaDb();
  const stmt = db.prepare(`SELECT * FROM data_sources WHERE id = ?`);
  stmt.bind([id]);
  if (!stmt.step()) {
    stmt.free();
    return null;
  }
  const cols = stmt.getColumnNames();
  const row = stmt.get();
  stmt.free();
  return mapDataSourceRow(cols, row, includeSecret);
}

export async function createDataSource(
  payload: DataSourceCreatePayload,
  tables: TableSchema[]
): Promise<DataSourcePublic> {
  const db = await getMetaDb();
  const id = `ds-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = nowIso();

  db.run(
    `INSERT INTO data_sources (id, name, dialect, is_built_in, host, port, database_name, username, password, ssl, blocked_tables, tables_json, last_synced_at, created_at)
     VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      payload.name.trim(),
      payload.dialect,
      payload.host.trim(),
      payload.port,
      payload.databaseName.trim(),
      payload.username.trim(),
      payload.password,
      payload.ssl ? 1 : 0,
      JSON.stringify(payload.blockedTables ?? []),
      JSON.stringify(tables),
      now,
      now,
    ]
  );
  persistMetaDb();
  const created = await getDataSourceById(id, false);
  if (!created) throw new Error('Failed to create data source');
  return created;
}

export async function updateDataSourceBlockedTables(
  id: string,
  blockedTables: string[]
): Promise<DataSourcePublic | null> {
  const db = await getMetaDb();
  db.run(`UPDATE data_sources SET blocked_tables = ? WHERE id = ?`, [
    JSON.stringify(blockedTables),
    id,
  ]);
  persistMetaDb();
  return getDataSourceById(id, false);
}

export async function updateDataSourceSchema(
  id: string,
  tables: TableSchema[]
): Promise<DataSourcePublic | null> {
  const db = await getMetaDb();
  db.run(`UPDATE data_sources SET tables_json = ?, last_synced_at = ? WHERE id = ?`, [
    JSON.stringify(tables),
    nowIso(),
    id,
  ]);
  persistMetaDb();
  return getDataSourceById(id, false);
}

export async function updateDataSourceConnection(
  id: string,
  payload: Omit<DataSourceCreatePayload, 'password'> & { password?: string },
  tables: TableSchema[]
): Promise<DataSourcePublic | null> {
  const existing = await getDataSourceById(id, true);
  if (!existing || existing.isBuiltIn) return null;

  const db = await getMetaDb();
  const nextPassword =
    payload.password !== undefined && payload.password !== ''
      ? payload.password
      : existing.password ?? '';

  db.run(
    `UPDATE data_sources
     SET name = ?, dialect = ?, host = ?, port = ?, database_name = ?, username = ?, password = ?, ssl = ?, tables_json = ?, last_synced_at = ?
     WHERE id = ?`,
    [
      payload.name.trim(),
      payload.dialect,
      payload.host.trim(),
      payload.port,
      payload.databaseName.trim(),
      payload.username.trim(),
      nextPassword,
      payload.ssl ? 1 : 0,
      JSON.stringify(tables),
      nowIso(),
      id,
    ]
  );
  persistMetaDb();
  return getDataSourceById(id, false);
}

export async function deleteDataSource(id: string): Promise<boolean> {
  const existing = await getDataSourceById(id);
  if (!existing || existing.isBuiltIn) return false;
  const db = await getMetaDb();
  db.run(`DELETE FROM data_sources WHERE id = ?`, [id]);
  db.run(`DELETE FROM glossary_terms WHERE data_source_id = ?`, [id]);
  db.run(`DELETE FROM sql_examples WHERE data_source_id = ?`, [id]);
  db.run(`DELETE FROM query_history WHERE data_source_id = ?`, [id]);
  persistMetaDb();
  return true;
}

// --- Glossary CRUD ---

export async function listGlossaryTerms(
  dataSourceId: string,
  includeDrafts = false
): Promise<GlossaryTerm[]> {
  const db = await getMetaDb();
  const statusFilter = includeDrafts ? '' : " AND status = 'active'";
  const stmt = db.prepare(
    `SELECT * FROM glossary_terms WHERE data_source_id = ?${statusFilter} ORDER BY CASE status WHEN 'draft' THEN 0 ELSE 1 END, updated_at DESC`
  );
  stmt.bind([dataSourceId]);
  const items: GlossaryTerm[] = [];
  while (stmt.step()) {
    const row = stmt.getAsObject();
    items.push({
      id: String(row.id),
      dataSourceId: String(row.data_source_id),
      term: String(row.term),
      aliases: JSON.parse(String(row.aliases_json || '[]')),
      definition: String(row.definition),
      sqlFormula: String(row.sql_formula),
      status: row.status === 'draft' ? 'draft' : 'active',
      updatedAt: String(row.updated_at),
    });
  }
  stmt.free();
  return items;
}

export async function upsertGlossaryTerm(input: {
  id?: string;
  dataSourceId: string;
  term: string;
  aliases: string[];
  definition: string;
  sqlFormula: string;
  status?: CalibrationStatus;
}): Promise<GlossaryTerm> {
  const db = await getMetaDb();
  const id = input.id?.trim() || `term-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const now = nowIso();
  const status: CalibrationStatus = input.status === 'active' ? 'active' : 'draft';

  db.run(
    `INSERT INTO glossary_terms (id, data_source_id, term, aliases_json, definition, sql_formula, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       term = excluded.term,
       aliases_json = excluded.aliases_json,
       definition = excluded.definition,
       sql_formula = excluded.sql_formula,
       status = excluded.status,
       updated_at = excluded.updated_at`,
    [
      id,
      input.dataSourceId,
      input.term.trim(),
      JSON.stringify(input.aliases.map((a) => a.trim()).filter(Boolean)),
      input.definition.trim(),
      input.sqlFormula.trim(),
      status,
      now,
    ]
  );
  persistMetaDb();
  return {
    id,
    dataSourceId: input.dataSourceId,
    term: input.term.trim(),
    aliases: input.aliases.map((a) => a.trim()).filter(Boolean),
    definition: input.definition.trim(),
    sqlFormula: input.sqlFormula.trim(),
    status,
    updatedAt: now,
  };
}

export async function deleteGlossaryTerm(id: string): Promise<void> {
  const db = await getMetaDb();
  db.run(`DELETE FROM glossary_terms WHERE id = ?`, [id]);
  persistMetaDb();
}

// --- SQL Examples CRUD ---

export async function listSqlExamples(
  dataSourceId: string,
  includeDrafts = false
): Promise<SqlExample[]> {
  const db = await getMetaDb();
  const statusFilter = includeDrafts ? '' : " AND status = 'active'";
  const stmt = db.prepare(
    `SELECT * FROM sql_examples WHERE data_source_id = ?${statusFilter} ORDER BY CASE status WHEN 'draft' THEN 0 ELSE 1 END, updated_at DESC`
  );
  stmt.bind([dataSourceId]);
  const items: SqlExample[] = [];
  while (stmt.step()) {
    const row = stmt.getAsObject();
    items.push({
      id: String(row.id),
      dataSourceId: String(row.data_source_id),
      question: String(row.question),
      sql: String(row.sql_text),
      tablesUsed: JSON.parse(String(row.tables_used_json || '[]')),
      notes: row.notes ? String(row.notes) : undefined,
      status: row.status === 'draft' ? 'draft' : 'active',
      updatedAt: String(row.updated_at),
    });
  }
  stmt.free();
  return items;
}

export async function upsertSqlExample(input: {
  id?: string;
  dataSourceId: string;
  question: string;
  sql: string;
  tablesUsed: string[];
  notes?: string;
  status?: CalibrationStatus;
}): Promise<SqlExample> {
  const db = await getMetaDb();
  const id = input.id?.trim() || `ex-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const now = nowIso();
  const status: CalibrationStatus = input.status === 'active' ? 'active' : 'draft';

  db.run(
    `INSERT INTO sql_examples (id, data_source_id, question, sql_text, tables_used_json, notes, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       question = excluded.question,
       sql_text = excluded.sql_text,
       tables_used_json = excluded.tables_used_json,
       notes = excluded.notes,
       status = excluded.status,
       updated_at = excluded.updated_at`,
    [
      id,
      input.dataSourceId,
      input.question.trim(),
      input.sql.trim(),
      JSON.stringify(input.tablesUsed),
      input.notes?.trim() ?? '',
      status,
      now,
    ]
  );
  persistMetaDb();
  return {
    id,
    dataSourceId: input.dataSourceId,
    question: input.question.trim(),
    sql: input.sql.trim(),
    tablesUsed: input.tablesUsed,
    notes: input.notes?.trim() ?? '',
    status,
    updatedAt: now,
  };
}

export async function deleteSqlExample(id: string): Promise<void> {
  const db = await getMetaDb();
  db.run(`DELETE FROM sql_examples WHERE id = ?`, [id]);
  persistMetaDb();
}

// --- Query History ---

export async function saveQueryHistory(result: QueryResultPayload): Promise<void> {
  const db = await getMetaDb();
  db.run(
    `INSERT INTO query_history (id, data_source_id, question, status, final_sql, chart_type, summary, row_count, self_correction_count, total_duration_ms, full_result_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      result.id,
      result.dataSourceId,
      result.question,
      result.status,
      result.finalSql,
      result.chartType,
      result.summary,
      result.rowCount,
      result.trace.selfCorrectionCount,
      result.trace.totalDurationMs,
      JSON.stringify(result),
      result.createdAt,
    ]
  );
  persistMetaDb();
}

export async function listQueryHistory(dataSourceId: string, limit = 25): Promise<QueryHistoryItem[]> {
  const db = await getMetaDb();
  const stmt = db.prepare(
    `SELECT * FROM query_history WHERE data_source_id = ? ORDER BY created_at DESC LIMIT ?`
  );
  stmt.bind([dataSourceId, limit]);
  const items: QueryHistoryItem[] = [];
  while (stmt.step()) {
    const row = stmt.getAsObject();
    let fullResult: QueryResultPayload | undefined;
    try {
      fullResult = JSON.parse(String(row.full_result_json));
    } catch {
      fullResult = undefined;
    }
    if (fullResult?.trace) {
      const outcome =
        fullResult.status === 'success'
          ? hasEffectiveData(fullResult.rows)
            ? 'success'
            : 'error'
          : fullResult.status === 'blocked'
            ? 'blocked'
            : 'error';
      fullResult.trace.selfCorrectionCount = countEffectiveRepairs(fullResult.trace.attempts, outcome);
      if (fullResult.status === 'blocked' && !fullResult.trace.blockReason) {
        fullResult.trace.blockReason = fullResult.trace.attempts.some((attempt) => attempt.sql)
          ? 'sql_guard'
          : 'model_refusal';
      }
    }
    items.push({
      id: String(row.id),
      dataSourceId: String(row.data_source_id),
      question: String(row.question),
      status: String(row.status) as 'success' | 'blocked' | 'error',
      finalSql: String(row.final_sql),
      chartType: String(row.chart_type) as ChartType,
      summary: String(row.summary),
      rowCount: Number(row.row_count),
      selfCorrectionCount: fullResult?.trace.selfCorrectionCount ?? Number(row.self_correction_count),
      totalDurationMs: Number(row.total_duration_ms),
      createdAt: String(row.created_at),
      fullResult,
    });
  }
  stmt.free();
  return items;
}
