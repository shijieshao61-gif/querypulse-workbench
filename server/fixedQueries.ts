import type {
  ChartConfig,
  ChartType,
  FixedQuestionInfo,
  QueryResultPayload,
  SqlAttemptTrace,
} from '../src/types.ts';
import { executeReadOnlySql } from './dbExecutor.ts';
import type { DataSourceRecord } from './metadataStore.ts';
import { isBlankResult } from './querySignals.ts';
import { validateReadOnlySql } from './sqlGuard.ts';

/**
 * 常用问题的“确定性固定查询”：
 * - 问题文字与配置中的 question 严格一致（比较时忽略标点、空格、大小写）才命中；
 * - 命中后直接执行预置 SQL，用固定模板生成结论，不调用大模型；
 * - 执行失败或没有数据时返回 null，由调用方交给 AI 兜底。
 */
export interface FixedQuery {
  id: string;
  /** 内置沙箱固定为 sandbox-ecommerce；外部 MySQL 库用 databaseName */
  dataSourceKey: string;
  question: string;
  sql: string;
  chartType: ChartType;
  xKey: string;
  yKeys: string[];
  unit?: string;
  /** 固定总结模板，支持 {rows}、{first.列名}、{last.列名} */
  summaryTemplate: string;
}

export const FIXED_QUERIES: FixedQuery[] = [
  // ---------- 内置 SQLite 沙箱 ----------
  {
    id: 'F-SB-01',
    dataSourceKey: 'sandbox-ecommerce',
    question: '11月的 GMV 是多少？',
    sql: `SELECT ROUND(SUM(pay_amount),2) AS gmv FROM fact_orders WHERE order_status != 'cancelled' AND strftime('%Y-%m', created_at) = '2026-11'`,
    chartType: 'kpi',
    xKey: '',
    yKeys: ['gmv'],
    unit: '元',
    summaryTemplate: '11 月 GMV 为 {first.gmv} 元。',
  },
  {
    id: 'F-SB-02',
    dataSourceKey: 'sandbox-ecommerce',
    question: '11月一共有多少有效订单？',
    sql: `SELECT COUNT(*) AS valid_orders FROM fact_orders WHERE order_status IN ('paid','completed') AND strftime('%Y-%m', created_at) = '2026-11'`,
    chartType: 'kpi',
    xKey: '',
    yKeys: ['valid_orders'],
    unit: '单',
    summaryTemplate: '11 月有效订单为 {first.valid_orders} 单。',
  },
  {
    id: 'F-SB-03',
    dataSourceKey: 'sandbox-ecommerce',
    question: '11月的客单价是多少？',
    sql: `SELECT ROUND(SUM(pay_amount)/NULLIF(COUNT(DISTINCT order_id),0),2) AS aov FROM fact_orders WHERE order_status IN ('paid','completed') AND strftime('%Y-%m', created_at) = '2026-11'`,
    chartType: 'kpi',
    xKey: '',
    yKeys: ['aov'],
    unit: '元',
    summaryTemplate: '11 月客单价为 {first.aov} 元。',
  },
  {
    id: 'F-SB-04',
    dataSourceKey: 'sandbox-ecommerce',
    question: '各一级类目的有效销售额分别是多少？按销售额降序',
    sql: `SELECT p.category AS category, ROUND(SUM(oi.item_amount),2) AS sales FROM fact_order_items oi JOIN fact_orders o ON oi.order_id = o.order_id JOIN dim_products p ON oi.product_id = p.product_id WHERE o.order_status IN ('paid','completed') GROUP BY p.category ORDER BY sales DESC`,
    chartType: 'bar',
    xKey: 'category',
    yKeys: ['sales'],
    unit: '元',
    summaryTemplate: '共 {rows} 个一级类目，销售额最高的是 {first.category}（{first.sales} 元）。',
  },
  {
    id: 'F-SB-05',
    dataSourceKey: 'sandbox-ecommerce',
    question: '7月到11月每个月的 GMV 是多少？按月升序',
    sql: `SELECT strftime('%Y-%m', created_at) AS month, ROUND(SUM(CASE WHEN order_status != 'cancelled' THEN pay_amount ELSE 0 END),2) AS gmv FROM fact_orders WHERE strftime('%Y-%m', created_at) BETWEEN '2026-07' AND '2026-11' GROUP BY month ORDER BY month`,
    chartType: 'line',
    xKey: 'month',
    yKeys: ['gmv'],
    unit: '元',
    summaryTemplate: '共 {rows} 个月，GMV 从 {first.month} 的 {first.gmv} 元变化到 {last.month} 的 {last.gmv} 元。',
  },
  {
    id: 'F-SB-06',
    dataSourceKey: 'sandbox-ecommerce',
    question: '销售额最高的前 5 个商品是哪些？',
    sql: `SELECT p.product_name, ROUND(SUM(oi.item_amount),2) AS sales FROM fact_order_items oi JOIN fact_orders o ON oi.order_id = o.order_id JOIN dim_products p ON oi.product_id = p.product_id WHERE o.order_status IN ('paid','completed') GROUP BY p.product_id, p.product_name ORDER BY sales DESC LIMIT 5`,
    chartType: 'bar',
    xKey: 'product_name',
    yKeys: ['sales'],
    unit: '元',
    summaryTemplate: '销售额最高的是 {first.product_name}（{first.sales} 元），共返回 {rows} 个商品。',
  },
  {
    id: 'F-SB-07',
    dataSourceKey: 'sandbox-ecommerce',
    question: '11月的用户复购率是多少？',
    sql: `WITH t AS (SELECT user_id, COUNT(DISTINCT order_id) AS c FROM fact_orders WHERE order_status IN ('paid','completed') AND strftime('%Y-%m', created_at) = '2026-11' GROUP BY user_id) SELECT ROUND(100.0 * SUM(CASE WHEN c >= 2 THEN 1 ELSE 0 END) / COUNT(*), 2) AS repurchase_pct FROM t`,
    chartType: 'kpi',
    xKey: '',
    yKeys: ['repurchase_pct'],
    unit: '%',
    summaryTemplate: '11 月用户复购率为 {first.repurchase_pct}%。',
  },

  // ---------- 真实 MySQL：jd_ops ----------
  {
    id: 'F-JD-01',
    dataSourceKey: 'jd_ops',
    question: '昨天卖了多少钱',
    sql: `SELECT ROUND(SUM(gmv),0) AS gmv FROM fact_daily_sku WHERE date_key = (SELECT MAX(date_key) FROM fact_daily_sku)`,
    chartType: 'kpi',
    xKey: '',
    yKeys: ['gmv'],
    unit: '元',
    summaryTemplate: '最新一天（昨天）GMV 为 {first.gmv} 元。',
  },
  {
    id: 'F-JD-02',
    dataSourceKey: 'jd_ops',
    question: '昨天有多少订单',
    sql: `SELECT SUM(orders) AS orders FROM fact_daily_sku WHERE date_key = (SELECT MAX(date_key) FROM fact_daily_sku)`,
    chartType: 'kpi',
    xKey: '',
    yKeys: ['orders'],
    unit: '单',
    summaryTemplate: '最新一天（昨天）订单数为 {first.orders} 单。',
  },
  {
    id: 'F-JD-03',
    dataSourceKey: 'jd_ops',
    question: '昨天的成交转化率是多少',
    sql: `SELECT ROUND(SUM(buyers)/NULLIF(SUM(uv),0)*100,2) AS cvr FROM fact_daily_sku WHERE date_key = (SELECT MAX(date_key) FROM fact_daily_sku)`,
    chartType: 'kpi',
    xKey: '',
    yKeys: ['cvr'],
    unit: '%',
    summaryTemplate: '最新一天（昨天）成交转化率为 {first.cvr}%。',
  },
  {
    id: 'F-JD-04',
    dataSourceKey: 'jd_ops',
    question: '昨天的客单价是多少',
    sql: `SELECT ROUND(SUM(gmv)/NULLIF(SUM(orders),0),2) AS aov FROM fact_daily_sku WHERE date_key = (SELECT MAX(date_key) FROM fact_daily_sku)`,
    chartType: 'kpi',
    xKey: '',
    yKeys: ['aov'],
    unit: '元',
    summaryTemplate: '最新一天（昨天）客单价为 {first.aov} 元。',
  },
  {
    id: 'F-JD-05',
    dataSourceKey: 'jd_ops',
    question: '各店铺的GMV是多少',
    sql: `SELECT s.shop_name AS 店铺, ROUND(SUM(f.gmv),0) AS gmv FROM fact_daily_sku f JOIN dim_shop s ON f.shop_id=s.shop_id GROUP BY s.shop_name ORDER BY gmv DESC`,
    chartType: 'bar',
    xKey: '店铺',
    yKeys: ['gmv'],
    unit: '元',
    summaryTemplate: '共 {rows} 个店铺，GMV 最高的是 {first.店铺}（{first.gmv} 元）。',
  },
  {
    id: 'F-JD-06',
    dataSourceKey: 'jd_ops',
    question: '2026年每个月的GMV',
    sql: `SELECT d.month AS 月份, ROUND(SUM(f.gmv),0) AS gmv FROM fact_daily_sku f JOIN dim_date d ON f.date_key=d.date_key WHERE d.year=2026 GROUP BY d.month ORDER BY d.month`,
    chartType: 'line',
    xKey: '月份',
    yKeys: ['gmv'],
    unit: '元',
    summaryTemplate: '2026 年共 {rows} 个月，{first.月份}月 GMV 为 {first.gmv} 元，{last.月份}月为 {last.gmv} 元。',
  },
  {
    id: 'F-JD-07',
    dataSourceKey: 'jd_ops',
    question: '2026年11月的GMV目标达成率是多少',
    sql: `SELECT ROUND(SUM(f.gmv)/NULLIF(t.month_target,0)*100,2) AS 达成率 FROM fact_daily_sku f JOIN dim_date d ON f.date_key=d.date_key JOIN dim_target t ON t.year=d.year AND t.month=d.month WHERE d.year=2026 AND d.month=11 GROUP BY t.month_target`,
    chartType: 'kpi',
    xKey: '',
    yKeys: ['达成率'],
    unit: '%',
    summaryTemplate: '2026 年 11 月 GMV 目标达成率为 {first.达成率}%。',
  },

  // ---------- 真实 MySQL：ecom_ops ----------
  {
    id: 'F-EC-01',
    dataSourceKey: 'ecom_ops',
    question: '上周整体的退款总金额是多少',
    sql: `SELECT ROUND(SUM(r.refund_amount), 2) AS refund_amount FROM fact_return r JOIN dim_date d ON r.date_key = d.date_key WHERE d.full_date >= DATE_SUB((SELECT MAX(full_date) FROM dim_date), INTERVAL 7 DAY) AND d.full_date < (SELECT MAX(full_date) FROM dim_date)`,
    chartType: 'kpi',
    xKey: '',
    yKeys: ['refund_amount'],
    unit: '元',
    summaryTemplate: '上周整体退款总金额为 {first.refund_amount} 元。',
  },
  {
    id: 'F-EC-02',
    dataSourceKey: 'ecom_ops',
    question: '各二级品类的订单数和退款金额分别是多少',
    sql: `WITH o AS (SELECT p.category AS category, COUNT(DISTINCT o.order_id) AS order_cnt FROM fact_order o JOIN fact_order_item i ON o.order_id = i.order_id JOIN dim_product p ON i.sku_id = p.sku_id WHERE o.pay_amount > 0 GROUP BY p.category), r AS (SELECT p.category AS category, ROUND(SUM(rt.refund_amount), 2) AS refund_amount FROM fact_return rt JOIN dim_product p ON rt.sku_id = p.sku_id GROUP BY p.category) SELECT o.category AS category, o.order_cnt AS order_cnt, COALESCE(r.refund_amount, 0) AS refund_amount FROM o LEFT JOIN r ON o.category = r.category ORDER BY o.order_cnt DESC`,
    chartType: 'bar',
    xKey: 'category',
    yKeys: ['order_cnt', 'refund_amount'],
    summaryTemplate: '共 {rows} 个二级品类；订单数最多的是 {first.category}，共 {first.order_cnt} 单，退款 {first.refund_amount} 元。',
  },
  {
    id: 'F-EC-03',
    dataSourceKey: 'ecom_ops',
    question: '2026双11预售期GMV是多少',
    sql: `SELECT ROUND(SUM(o.pay_amount), 2) AS gmv FROM fact_order o JOIN dim_activity a ON o.activity_id = a.activity_id WHERE o.pay_amount > 0 AND a.is_presale = 1 AND a.activity_name LIKE '双11%' AND YEAR(a.start_date) = 2026`,
    chartType: 'kpi',
    xKey: '',
    yKeys: ['gmv'],
    unit: '元',
    summaryTemplate: '2026 双 11 预售期 GMV 为 {first.gmv} 元。',
  },
  {
    id: 'F-EC-04',
    dataSourceKey: 'ecom_ops',
    question: '退款金额最高的前5家店铺',
    sql: `SELECT s.shop_name AS shop_name, ROUND(SUM(r.refund_amount), 2) AS refund_amount FROM fact_return r JOIN fact_order o ON r.order_id = o.order_id JOIN dim_shop s ON o.shop_id = s.shop_id GROUP BY s.shop_id, s.shop_name ORDER BY refund_amount DESC LIMIT 5`,
    chartType: 'bar',
    xKey: 'shop_name',
    yKeys: ['refund_amount'],
    unit: '元',
    summaryTemplate: '退款金额最高的店铺是 {first.shop_name}（{first.refund_amount} 元），共返回 {rows} 家。',
  },
  {
    id: 'F-EC-05',
    dataSourceKey: 'ecom_ops',
    question: '近半年每月退款金额以及环比变化率',
    sql: `WITH m AS (SELECT d.year AS year, d.month AS month, SUM(r.refund_amount) AS refund_amount FROM fact_return r JOIN dim_date d ON r.date_key = d.date_key WHERE d.full_date >= DATE_FORMAT(DATE_SUB((SELECT MAX(full_date) FROM dim_date), INTERVAL 5 MONTH), '%Y-%m-01') GROUP BY d.year, d.month) SELECT year, month, ROUND(refund_amount, 2) AS refund_amount, ROUND((refund_amount - LAG(refund_amount) OVER (ORDER BY year, month)) / NULLIF(LAG(refund_amount) OVER (ORDER BY year, month), 0) * 100, 2) AS mom_rate_pct FROM m ORDER BY year, month`,
    chartType: 'line',
    xKey: 'month',
    yKeys: ['refund_amount', 'mom_rate_pct'],
    summaryTemplate: '近半年共 {rows} 个月；{last.year} 年 {last.month} 月退款 {last.refund_amount} 元，环比 {last.mom_rate_pct}%。',
  },
  {
    id: 'F-EC-06',
    dataSourceKey: 'ecom_ops',
    question: '退款订单占全部成交订单的占比',
    sql: `SELECT ROUND(100.0 * COUNT(DISTINCT r.order_id) / NULLIF(COUNT(DISTINCT o.order_id), 0), 2) AS refund_order_rate_pct FROM fact_order o LEFT JOIN fact_return r ON r.order_id = o.order_id WHERE o.pay_amount > 0`,
    chartType: 'kpi',
    xKey: '',
    yKeys: ['refund_order_rate_pct'],
    unit: '%',
    summaryTemplate: '退款订单占全部成交订单的 {first.refund_order_rate_pct}%。',
  },
];

/** 去掉标点、空格并统一大小写，用于“严格但容错格式”的匹配 */
export function normalizeFixedQuestion(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

/** 数据源对应的固定查询分组：内置沙箱用 sandbox-ecommerce，外部库用 databaseName */
export function fixedQueryDataSourceKey(
  dataSource: Pick<DataSourceRecord, 'id' | 'isBuiltIn' | 'databaseName'>
): string {
  if (dataSource.isBuiltIn) return 'sandbox-ecommerce';
  return (dataSource.databaseName ?? '').trim().toLowerCase();
}

/** 当前数据源的常用问题（供页面按钮展示） */
export function listFixedQuestions(
  dataSource: Pick<DataSourceRecord, 'id' | 'isBuiltIn' | 'databaseName'>
): FixedQuestionInfo[] {
  const key = fixedQueryDataSourceKey(dataSource);
  return FIXED_QUERIES.filter((q) => q.dataSourceKey === key).map((q) => ({
    id: q.id,
    question: q.question,
  }));
}

/** 精确匹配：问题文字归一化后与配置的问题一致才命中 */
export function findFixedQuery(
  question: string,
  dataSource: Pick<DataSourceRecord, 'id' | 'isBuiltIn' | 'databaseName'>
): FixedQuery | undefined {
  const key = fixedQueryDataSourceKey(dataSource);
  const target = normalizeFixedQuestion(question);
  return FIXED_QUERIES.find(
    (q) => q.dataSourceKey === key && normalizeFixedQuestion(q.question) === target
  );
}

function formatTemplateValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') {
    // 年份/月份等小数字不加千分位（避免出现“2,026 年”）
    if (Math.abs(value) < 10000) return String(value);
    return Number.isInteger(value)
      ? value.toLocaleString('zh-CN')
      : value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  }
  const text = String(value).trim();
  if (text !== '' && /^-?\d+(\.\d+)?$/.test(text)) {
    const num = Number(text);
    if (Math.abs(num) < 10000) return String(num);
    return Number.isInteger(num)
      ? num.toLocaleString('zh-CN')
      : num.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  }
  return text;
}

/** 用固定模板生成结论：支持 {rows}、{first.列名}、{last.列名} */
export function renderFixedSummary(
  template: string,
  rows: Record<string, unknown>[]
): string {
  return template.replace(/\{([^{}]+)\}/g, (whole, rawKey: string) => {
    const key = rawKey.trim();
    if (key === 'rows') return String(rows.length);
    const match = /^(first|last)\.(.+)$/.exec(key);
    if (!match) return whole;
    const row = match[1] === 'first' ? rows[0] : rows[rows.length - 1];
    if (!row) return '—';
    const column = match[2].trim();
    if (!(column in row)) return '—';
    return formatTemplateValue(row[column]);
  });
}

function resolveFixedChartConfig(
  fixed: FixedQuery,
  columns: string[],
  rows: Record<string, unknown>[]
): ChartConfig {
  let xKey = fixed.xKey;
  if (xKey && !columns.includes(xKey)) xKey = columns[0] ?? '';
  let yKeys = fixed.yKeys.filter((k) => columns.includes(k));
  if (yKeys.length === 0) {
    yKeys = columns.filter((col) => {
      if (col === xKey && columns.length > 1) return false;
      const sample = rows[0]?.[col];
      return typeof sample === 'number' || (!isNaN(Number(sample)) && sample !== null && sample !== '');
    });
  }
  return {
    xKey,
    yKeys,
    title: fixed.question,
    valueUnit: fixed.unit,
  };
}

/**
 * 执行命中的固定查询并构造与 AI 结果同结构的结果对象。
 * SQL 校验/执行失败或没有有效数据时返回 null（交给 AI 兜底）。
 */
export async function runFixedQuery(
  dataSource: DataSourceRecord,
  fixed: FixedQuery
): Promise<QueryResultPayload | null> {
  const startedAt = Date.now();
  const guard = validateReadOnlySql(fixed.sql, dataSource.dialect, dataSource.blockedTables);
  if (!guard.allowed) return null;

  let execRes: Awaited<ReturnType<typeof executeReadOnlySql>>;
  try {
    execRes = await executeReadOnlySql(dataSource, guard.normalizedSql);
  } catch {
    return null;
  }
  if (isBlankResult(execRes.rows)) return null;

  const attempts: SqlAttemptTrace[] = [
    {
      attempt: 1,
      sql: guard.normalizedSql,
      astPassed: true,
      astMessage: guard.reason,
      executionSuccess: true,
      durationMs: Date.now() - startedAt,
    },
  ];

  let chartType = fixed.chartType;
  const chartConfig = resolveFixedChartConfig(fixed, execRes.columns, execRes.rows);
  if (chartType !== 'table' && chartType !== 'kpi' && chartConfig.yKeys.length === 0) {
    chartType = 'table';
  }

  return {
    id: `f-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    dataSourceId: dataSource.id,
    question: fixed.question,
    status: 'success',
    finalSql: guard.normalizedSql,
    columns: execRes.columns,
    rows: execRes.rows,
    rowCount: execRes.rows.length,
    truncated: execRes.truncated,
    chartType,
    chartConfig,
    summary: renderFixedSummary(fixed.summaryTemplate, execRes.rows),
    fixedQuery: { id: fixed.id, question: fixed.question },
    trace: {
      retrieval: { matchedTables: [], recalledTerms: [], recalledExamples: [] },
      reasoning: `命中常用问题固定查询 ${fixed.id}，直接执行预置 SQL，未调用大模型。`,
      attempts,
      selfCorrectionCount: 0,
      securityStatus: 'passed',
      securityDetail: guard.reason,
      totalDurationMs: Date.now() - startedAt,
    },
    createdAt: new Date().toISOString(),
  };
}
