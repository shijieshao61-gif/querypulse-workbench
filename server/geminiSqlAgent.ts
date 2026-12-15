import { Type } from '@google/genai';
import type {
  ChartConfig,
  ChartType,
  ClarificationHandling,
  ClarificationRequest,
  DbDialect,
  QueryResultPayload,
  SqlAttemptTrace,
} from '../src/types.ts';
import { executeReadOnlySql } from './dbExecutor.ts';
import {
  type DataSourceRecord,
  listGlossaryTerms,
  listSqlExamples,
  saveQueryHistory,
} from './metadataStore.ts';
import { type CalibrationContext, retrieveCalibrationContext } from './ragEngine.ts';
import { validateReadOnlySql } from './sqlGuard.ts';
import { generateJsonContent, generateTextContent, resolveLlmConfig } from './llmClient.ts';
import { buildClarifyPromptBlock, normalizeClarification } from './clarify.ts';
import { buildNoDataSummary, countEffectiveRepairs, hasEffectiveData, isBlankResult } from './querySignals.ts';

function dialectLabel(dialect: DbDialect): string {
  if (dialect === 'sqlite') return 'SQLite 3';
  if (dialect === 'postgresql') return 'PostgreSQL';
  return 'MySQL 8.0';
}

function todayLabel(): string {
  const now = new Date();
  const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()];
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}（${weekday}）`;
}

function quoteIdent(name: string, dialect: DbDialect): string {
  return name
    .replace(/[`"]/g, '')
    .split('.')
    .map((part) => (dialect === 'mysql' ? `\`${part}\`` : `"${part}"`))
    .join('.');
}

const TIME_COLUMN_PATTERN = /(_at|_date|_time|_dt)$/i;

/** 把日期或数字转成可比较的时间戳；解析不了就当作最早 */
function toComparableTime(value: unknown): number {
  if (typeof value === 'number') return value;
  const text = String(value ?? '').trim();
  const parsed = Date.parse(text.replace(' ', 'T'));
  if (!Number.isNaN(parsed)) return parsed;
  const num = Number(text);
  return Number.isNaN(num) ? Number.NEGATIVE_INFINITY : num;
}

/** 兜底探测：读授权表里最像「时间字段」的列，选出数据最新日期最大的那个范围（失败则静默返回 null） */
async function probeTimeRange(dataSource: DataSourceRecord): Promise<string | null> {
  const blocked = new Set(dataSource.blockedTables.map((t) => t.toLowerCase()));
  const candidates: Array<{ table: string; column: string }> = [];
  for (const table of dataSource.tables) {
    if (blocked.has(table.name.toLowerCase())) continue;
    for (const column of table.columns) {
      if (TIME_COLUMN_PATTERN.test(column.name)) {
        candidates.push({ table: table.name, column: column.name });
      }
    }
  }

  const ranges: Array<{ label: string; latest: number }> = [];
  for (const target of candidates.slice(0, 10)) {
    try {
      const sql = `SELECT MIN(${quoteIdent(target.column, dataSource.dialect)}) AS min_v, MAX(${quoteIdent(
        target.column,
        dataSource.dialect
      )}) AS max_v FROM ${quoteIdent(target.table, dataSource.dialect)}`;
      const res = await executeReadOnlySql(dataSource, sql);
      const row = res.rows[0];
      const min = row?.min_v;
      const max = row?.max_v;
      if (min !== null && min !== undefined && max !== null && max !== undefined) {
        ranges.push({
          label: `${target.table}.${target.column} 覆盖 ${String(min)} ~ ${String(max)}`,
          latest: toComparableTime(max),
        });
      }
    } catch {
      // 该列不支持 MIN/MAX（如非文本时间类型），换下一个候选
    }
  }
  if (ranges.length === 0) return null;
  // 取“最新日期最大”的那一列作为数据时间范围，避免被活动表 / 商品上架日期等次要时间列带偏
  ranges.sort((a, b) => b.latest - a.latest);
  return ranges[0].label;
}

function buildSchemaPrompt(ctx: CalibrationContext, dataRange?: string | null): string {
  const tableLines = ctx.allowedTables.map((t) => {
    const cols = t.columns
      .map(
        (c) =>
          `  - ${c.name} (${c.type}${c.isPrimaryKey ? ', PK' : ''})${c.comment ? `: ${c.comment}` : ''}`
      )
      .join('\n');
    return `表名: ${t.name}${t.comment ? ` (${t.comment})` : ''}\n${cols}`;
  });

  const blockedLine =
    ctx.blockedTables.length > 0
      ? `\n受保护敏感禁止访问表（严禁在任何 SQL 中引用）：${ctx.blockedTables.join(', ')}`
      : '';

  const glossaryBlock =
    ctx.matchedGlossary.length > 0
      ? ctx.matchedGlossary
          .map(
            (g) =>
              `- 【${g.term}】(别名: ${g.aliases.join('/') || '无'})\n  口径定义: ${g.definition}\n  标准 SQL 表达式参考: ${g.sqlFormula}`
          )
          .join('\n')
      : '（无特定命中术语，请严格依据表字段含义作答）';

  const examplesBlock =
    ctx.matchedExamples.length > 0
      ? ctx.matchedExamples
          .map(
            (ex, idx) =>
              `示例 ${idx + 1}: 问题="${ex.question}"\n参考 SQL:\n${ex.sql}${ex.notes ? `\n说明: ${ex.notes}` : ''}`
          )
          .join('\n\n')
      : '（无相似参考 SQL 示例）';

  const rangeBlock = dataRange
    ? `\n可用数据时间范围：${dataRange}（数据可能不是实时最新的，相对时间请以此为准）`
    : '';

  return `=== 授权数据库 Schema ===
${tableLines.join('\n\n')}${blockedLine}${rangeBlock}

=== 召回的业务术语口径 ===
${glossaryBlock}

=== 召回的标准 SQL 示例 (Few-Shot) ===
${examplesBlock}`;
}

interface GeneratedSqlPlan {
  sql: string;
  reasoning: string;
  chartType: ChartType;
  chartConfig: ChartConfig;
  cannotAnswerReason?: string;
  /** 需要先向用户反问确认时存在 */
  clarification?: ClarificationRequest;
}

async function generateSqlPlan(
  dialect: DbDialect,
  question: string,
  schemaContext: string,
  repairContext?: { failedSql: string; errorMessage: string },
  clarifyPrompt?: string,
  allowClarify = true
): Promise<GeneratedSqlPlan> {
  const dialectName = dialectLabel(dialect);
  const dialectTips =
    dialect === 'sqlite'
      ? `日期格式化请使用 strftime('%Y-%m', col) 或 substr(col, 1, 7)；数值保留两位小数使用 ROUND(val, 2)；除法防零使用 NULLIF(..., 0)。`
      : dialect === 'postgresql'
        ? `日期格式化请使用 TO_CHAR(col::timestamp, 'YYYY-MM')；避免整数除法截断可乘以 100.0 或 ::numeric；字段别名带中文建议用双引号。`
        : `日期格式化请使用 DATE_FORMAT(col, '%Y-%m')；除法防零使用 NULLIF(..., 0)；标识符可使用反引号。`;

  const clarifyRule = allowClarify
    ? `13. **反问澄清（最多一轮，宁可少问）**：只有当用户的提问存在关键歧义、不确认就可能明显算错时，才先反问确认，而不是硬猜。以下情况应当反问：
   - 时间段没说清：例如「帮我看看销售额」「转化率是多少」这类问题完全没说统计时间，而数据时间范围也不能唯一确定（如果问题本身是「整体 / 全部 / 一共有多少」或问 SKU 数、店铺数这类静态数量，则不需要确认时间）
   - 指标口径有歧义：例如「销售额」可能是含退款的 GMV，也可能是扣除退款后的净额；「转化率」可能是成交转化率或加购转化率
   - 对象 / 名称对不上唯一：例如说「京东店」但库里有 2 家京东店铺，或者名称找不到
   - 问题太短太模糊：例如「卖得怎么样」「看看数据」，不知道想看什么指标
   - 当前库缺少所需的数据、表或字段：例如问「退款金额」但当前库没有退款表 / 退款字段，这时不要自行用负 GMV 等替代口径，先反问确认
   能从 Schema、术语口径、可用数据时间范围合理确定的，就直接查，不要反问。
   反问时：needClarification=true，clarifyQuestion=一句简短中文问句，clarifyReason=为什么问（简短中文），clarifyOptions=2~4 个可直接点击的简短候选答案（不要带编号），sql 置为空字符串。
   正常查询时：needClarification=false，正常输出 sql。
   如果用户已经补充了回答、或选择了不回答、或系统关闭了反问：不要再反问，直接生成 SQL（确实无法回答时才用 cannotAnswerReason）。`
    : `13. 本次不要反问澄清：needClarification 必须为 false，直接输出 sql；如有关键不确定，请采用合理默认并在 reasoning 中说明假设。`;

  const systemInstruction = `你是一位资深的数据分析与 ${dialectName} Text-to-SQL 专家。
请严格根据提供的「授权数据库 Schema」、「召回的业务术语口径」和「标准 SQL 示例」回答业务人员的提问。

核心规则：
1. 只能生成一条只读 SELECT 查询（可使用 WITH CTE），绝对禁止生成 INSERT/UPDATE/DELETE/DROP/ALTER 等任何写操作或 DDL。
2. 如果用户明确要求修改/删除数据，或者要求查询「受保护敏感禁止访问表」中的字段（如手机号、身份证、密码哈希），请在 cannotAnswerReason 中用中文礼貌拒绝并说明原因，同时将 sql 置为空字符串。
3. 严格使用 ${dialectName} 合法语法：${dialectTips}
4. 优先复用召回的「业务术语口径」与「标准 SQL 示例」中的过滤条件（如 order_status IN ('paid', 'completed')、GMV 排除 cancelled 等）。
5. 当前系统日期是 ${todayLabel()}。用户说的「本月 / 上个月 / 最近 N 个月 / 今年 / 去年同期」等相对时间，一般以此日期为基准推算；除非用户明确说出年份，否则不要假设成任何其他年份（尤其不要写成 2024 年）。但如果上方「可用数据时间范围」显示数据的最新日期早于今天（数据有延迟），则所有相对时间（昨天 / 今天 / 最近一天 / 最新数据 / 上周 / 最近 N 天 / 本月 / 上个月 / 近半年 / 今年等）都应改以数据的最新日期为基准，避免查一个没有数据的区间。
6. **只输出问题真正问到的列**：问「多少」就只给一个数值列；问「哪个 / 最高 / 最低」只给对象列 + 该指标列；问「排名 / 前 N」只给对象列 + 排序指标列。**不要附加品类、品牌、年份、季度、月份、辅助计数等用户没有问到的列**。特别注意：单行汇总类（KPI）问题只返回指标列，不要附带 year / quarter / month / shop_name 等分组列（除非用户明确要求「按…分组」或问「哪个月 / 哪个店铺」）。例外：时间序列保留时间列，分组对比保留分组列，这是图表绑定坐标轴所必需的。
7. 为列表或明细类查询默认加上合理 LIMIT（不超过 200）；所有输出列名请使用简洁清晰的英文 snake_case 别名（如 month, gmv, category, repurchase_rate_pct），方便图表组件自动绑定字段。
8. chartType 仅限从 'bar' | 'line' | 'pie' | 'kpi' | 'table' 中选择最贴合结果形态的一种：
   - 时间序列/月度趋势 -> 'line'
   - 分类对比/排行榜 -> 'bar'
   - 构成占比（<= 8 项） -> 'pie'
   - 单行核心汇总指标（1 行 1~4 个数字） -> 'kpi'
   - 明细列表或多维度宽表 -> 'table'
9. 对比类问题的输出形状：
   - 「同比 / 环比」只问增长率或「增长了多少个百分点」：返回 1 行 1 列的变化率，不要附带本期值、基期值；
   - 「A 和 B 相比变化多少」：返回 1 行，列为本期值、基期值、变化率，不要额外加问题没问的「变化量」列；
   - 「每个季度 / 每个月」的跨年（或多个时段）对比：返回宽表，每行一个季度 / 月份，每个时段各占一列（如 quarter, gmv_2025, gmv_2026），不要把时段展开成多行；
   - 「A 和 B 对比」（同一维度的两个取值，如两个活动、两个店铺、两个品类）：每行一个取值，返回该取值及其指标，不要合并成一行。
10. 输出时间列时优先使用维度表里已有的字段（如 dim_date.year / dim_date.month，月份用 1-12 的整数），不要自行格式化成字符串；只有当数据表里只有完整日期 / 时间戳字段时，才格式化成 'YYYY-MM' 这类字符串。
11. **多事实表 / 目标表必须先聚合到同一粒度再连接**：把订单、流量、退款等多张事实表写在同一条 SQL 里时，必须先在各自的 CTE / 子查询里按公共维度（如 date_key、shop_id）聚合，再按该维度 JOIN；事实明细表与目标表（如 dim_target，月粒度）连接时，也必须先把明细 SUM 聚合到「年+月」或「年+季度」粒度，再与目标表按年+月 JOIN。禁止把明细行直接与目标表或另一张事实表 JOIN，否则目标值 / 指标会按对方行数被成倍放大（fan-out），算出的达成率会偏小数个数量级。
12. **缺少目标数据时不要硬算「达成率」**：如果问题要求「目标值 / 达成率 / 完成率 / 剩余日均」等必须有目标表（如 dim_target）才能计算的指标，而授权 Schema 里没有目标表或目标字段，必须在 cannotAnswerReason 中明确说明「授权数据库缺少目标数据，无法计算」，并把 sql 置为空字符串；禁止用占比、排名、同比等其他指标冒充达成率。
${clarifyRule}`;

  const userPrompt = repairContext
    ? `${schemaContext}

=== 用户原始问题 ===
${question}

=== 上一次 SQL 执行失败，请修复 ===
失败的 SQL：
${repairContext.failedSql}

数据库或校验报错信息：
${repairContext.errorMessage}

请分析报错原因并输出修复后的正确 ${dialectName} 只读 SELECT SQL。${clarifyPrompt ?? ''}`
    : `${schemaContext}

=== 用户提问 ===
${question}${clarifyPrompt ?? ''}`;

  const rawText = await generateJsonContent({
    systemInstruction,
    prompt: userPrompt,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        sql: {
          type: Type.STRING,
          description: 'Generated single read-only SELECT SQL query, or empty string if refused.',
        },
        reasoning: {
          type: Type.STRING,
          description: 'Concise Chinese explanation of table joins, glossary rules, and logic used.',
        },
        chartType: {
          type: Type.STRING,
          description: "Best visualization type: 'bar' | 'line' | 'pie' | 'kpi' | 'table'.",
        },
        xKey: {
          type: Type.STRING,
          description: 'Column name in SELECT output used for X-axis / category label (or empty for kpi).',
        },
        yKeys: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Numeric column names in SELECT output used for Y-axis / metrics.',
        },
        chartTitle: {
          type: Type.STRING,
          description: 'Concise Chinese title for the chart or result card.',
        },
        valueUnit: {
          type: Type.STRING,
          description: 'Optional unit suffix like 元, %, 单, 件.',
        },
        cannotAnswerReason: {
          type: Type.STRING,
          description: 'Non-empty Chinese reason only if query violates safety rules or is impossible.',
        },
        needClarification: {
          type: Type.BOOLEAN,
          description:
            'True only when you must ask the user a clarifying question before writing SQL; otherwise false.',
        },
        clarifyQuestion: {
          type: Type.STRING,
          description: 'Short Chinese clarifying question (only when needClarification=true).',
        },
        clarifyReason: {
          type: Type.STRING,
          description: 'Short Chinese reason explaining why you need to ask (only when needClarification=true).',
        },
        clarifyOptions: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description:
            '2-4 short clickable candidate answers without numbering (only when needClarification=true).',
        },
      },
      required: ['sql', 'reasoning', 'chartType', 'xKey', 'yKeys', 'chartTitle'],
    },
  });
  const parsed = JSON.parse(rawText) as {
    sql?: string;
    reasoning?: string;
    chartType?: string;
    xKey?: string;
    yKeys?: string[];
    chartTitle?: string;
    valueUnit?: string;
    cannotAnswerReason?: string;
    needClarification?: unknown;
    clarifyQuestion?: unknown;
    clarifyReason?: unknown;
    clarifyOptions?: unknown;
  };

  const clarification = allowClarify ? normalizeClarification(parsed) : null;

  const validCharts: ChartType[] = ['bar', 'line', 'pie', 'kpi', 'table'];
  const chartType: ChartType = validCharts.includes(parsed.chartType as ChartType)
    ? (parsed.chartType as ChartType)
    : 'table';

  return {
    sql: (parsed.sql ?? '').trim(),
    reasoning: (parsed.reasoning ?? '已完成语义解析与 SQL 构建。').trim(),
    chartType,
    chartConfig: {
      xKey: (parsed.xKey ?? '').trim(),
      yKeys: Array.isArray(parsed.yKeys) ? parsed.yKeys.filter(Boolean) : [],
      title: (parsed.chartTitle ?? question).trim(),
      valueUnit: parsed.valueUnit?.trim() || undefined,
    },
    cannotAnswerReason: parsed.cannotAnswerReason?.trim() || undefined,
    ...(clarification ? { clarification } : {}),
  };
}

async function generateBusinessSummary(
  question: string,
  sql: string,
  rows: Record<string, unknown>[],
  reasoning?: string
): Promise<string> {
  if (isBlankResult(rows)) {
    return buildNoDataSummary(reasoning);
  }

  const sampleRows = rows.slice(0, 15);
  try {
    const summary = await generateTextContent({
      systemInstruction:
        '你是一位严谨的商业数据分析师。请用 2-3 句简明扼要的中文概括查询结果的核心业务发现，务必引用样本中的真实数字、极值或趋势变化，不使用空洞套话，不输出 Markdown 标题。样本仅为前 15 行时，不得声称已检查全部明细；若样本不足以代表整体，请明确说明。',
      prompt: `用户问题：${question}
执行 SQL：${sql}
总返回行数：${rows.length}
前 ${sampleRows.length} 行数据样本：
${JSON.stringify(sampleRows)}`,
    });
    return summary || `查询共返回 ${rows.length} 条结果，已为您渲染对应可视化视图。`;
  } catch {
    return `查询成功执行，共返回 ${rows.length} 条记录。`;
  }
}

export interface TextToSqlPipelineOptions {
  saveHistory?: boolean;
  /** 是否允许在提问不明确时先反问（默认 true） */
  allowClarify?: boolean;
  /** 用户对上一轮反问的回答或“不用问直接查”的选择 */
  clarify?: ClarificationHandling;
}

export async function runTextToSqlPipeline(
  dataSource: DataSourceRecord,
  question: string,
  options: TextToSqlPipelineOptions = {}
): Promise<QueryResultPayload> {
  const startedAt = Date.now();
  const queryId = `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  // 提前解析模型配置：缺少 Key 时直接抛出可读的错误提示
  resolveLlmConfig();

  const allowClarify = options.allowClarify !== false;
  const canClarify = allowClarify && !options.clarify;
  const clarifyPrompt = buildClarifyPromptBlock(options.clarify, allowClarify);

  const [glossary, examples] = await Promise.all([
    listGlossaryTerms(dataSource.id),
    listSqlExamples(dataSource.id),
  ]);

  const retrievalCtx = retrieveCalibrationContext(
    question,
    dataSource.tables,
    dataSource.blockedTables,
    glossary,
    examples
  );
  const dataRange = await probeTimeRange(dataSource).catch(() => null);
  const schemaPrompt = buildSchemaPrompt(retrievalCtx, dataRange);

  const attempts: SqlAttemptTrace[] = [];
  let currentPlan: GeneratedSqlPlan | null = null;
  let repairContext: { failedSql: string; errorMessage: string } | undefined;
  let finalRows: Record<string, unknown>[] = [];
  let finalColumns: string[] = [];
  let finalTruncated = false;
  let securityStatus: 'passed' | 'blocked' = 'passed';
  let securityDetail = 'AST 只读校验通过';
  let blockReason: 'model_refusal' | 'sql_guard' | undefined;
  let finalError: string | undefined;
  let finalStatus: 'success' | 'blocked' | 'error' = 'error';

  const MAX_ATTEMPTS = 3; // 1 initial + up to 2 self-corrections
  let blankRetried = false; // 空结果兜底只重试一次，避免把重试次数耗在"确实没数据"的问题上

  for (let attemptIdx = 1; attemptIdx <= MAX_ATTEMPTS; attemptIdx++) {
    const attemptStart = Date.now();
    const plan = await generateSqlPlan(
      dataSource.dialect,
      question,
      schemaPrompt,
      repairContext,
      clarifyPrompt,
      canClarify
    );
    currentPlan = plan;

    // 模型判断问题不明确：先反问用户，不执行 SQL，也不写历史记录
    if (plan.clarification && canClarify && attemptIdx === 1) {
      return {
        id: queryId,
        dataSourceId: dataSource.id,
        question,
        status: 'clarify',
        finalSql: '',
        columns: [],
        rows: [],
        rowCount: 0,
        truncated: false,
        chartType: 'table',
        chartConfig: { xKey: '', yKeys: [], title: question },
        summary: '',
        clarification: plan.clarification,
        trace: {
          retrieval: retrievalCtx.trace,
          reasoning: plan.reasoning,
          attempts: [],
          selfCorrectionCount: 0,
          securityStatus: 'passed',
          securityDetail: '等待用户确认口径',
          totalDurationMs: Date.now() - startedAt,
        },
        createdAt: new Date().toISOString(),
      };
    }

    if (plan.cannotAnswerReason && !plan.sql) {
      securityStatus = 'blocked';
      securityDetail = plan.cannotAnswerReason;
      blockReason = 'model_refusal';
      finalStatus = 'blocked';
      finalError = plan.cannotAnswerReason;
      attempts.push({
        attempt: attemptIdx,
        sql: '',
        astPassed: false,
        astMessage: plan.cannotAnswerReason,
        executionSuccess: false,
        errorMessage: plan.cannotAnswerReason,
        durationMs: Date.now() - attemptStart,
      });
      break;
    }

    const guard = validateReadOnlySql(
      plan.sql,
      dataSource.dialect,
      dataSource.blockedTables
    );

    if (!guard.allowed) {
      // Distinguish hard security/policy block (write op or blocked table) vs pure AST syntax issue
      const isPolicyBlock =
        guard.reason.includes('只读安全拦截') ||
        guard.reason.includes('敏感表访问拦截') ||
        guard.reason.includes('安全策略拦截');

      attempts.push({
        attempt: attemptIdx,
        sql: guard.normalizedSql || plan.sql,
        astPassed: false,
        astMessage: guard.reason,
        executionSuccess: false,
        errorMessage: guard.reason,
        durationMs: Date.now() - attemptStart,
      });

      if (isPolicyBlock) {
        securityStatus = 'blocked';
        securityDetail = guard.reason;
        blockReason = 'sql_guard';
        finalStatus = 'blocked';
        finalError = guard.reason;
        break;
      }

      // AST syntax mismatch: trigger self-correction if attempts remain
      repairContext = {
        failedSql: plan.sql,
        errorMessage: guard.reason,
      };
      finalError = guard.reason;
      continue;
    }

    // AST passed -> execute against target database
    try {
      const execRes = await executeReadOnlySql(dataSource, guard.normalizedSql);
      const blank = isBlankResult(execRes.rows);

      // 兜底：SQL 执行成功但结果为空 / 全 NULL，多半是时间范围或过滤条件猜错了，给它一次自我修正机会
      if (blank && !blankRetried && attemptIdx < MAX_ATTEMPTS) {
        blankRetried = true;
        const range = await probeTimeRange(dataSource);
        attempts.push({
          attempt: attemptIdx,
          sql: guard.normalizedSql,
          astPassed: true,
          astMessage: `${guard.reason}（结果为空，触发兜底重试）`,
          executionSuccess: true,
          errorMessage: '查询执行成功，但未返回任何有效数据行',
          durationMs: Date.now() - attemptStart,
        });
        repairContext = {
          failedSql: guard.normalizedSql,
          errorMessage:
            `上一次 SQL 已经执行成功，但返回 ${execRes.rows.length} 行且所有数值为空。` +
            `今天是 ${todayLabel()}。` +
            (range ? `数据库中可用的时间范围：${range}。` : '') +
            `请先判断用户用的是哪种时间表达：` +
            `(a) 相对时间（本月 / 上个月 / 最近 N 个月 / 今年 / 去年同期等）——说明你的年份推算错了，请按上面的真实时间范围重新推算并修正 SQL；` +
            `(b) 用户明确指定了年份或月份——如果那个时间段确实没有数据，严禁偷偷替换成别的时间段，` +
            `请保持用户指定的时间条件不变，并在 reasoning 中明确写出「库内数据仅覆盖 X~Y，所问时间段无数据」。`,
        };
        continue;
      }

      finalRows = execRes.rows;
      finalColumns = execRes.columns;
      finalTruncated = execRes.truncated;
      securityStatus = 'passed';
      securityDetail = guard.reason;
      finalStatus = 'success';
      finalError = undefined;
      currentPlan = { ...plan, sql: guard.normalizedSql };

      attempts.push({
        attempt: attemptIdx,
        sql: guard.normalizedSql,
        astPassed: true,
        astMessage: guard.reason,
        executionSuccess: true,
        durationMs: Date.now() - attemptStart,
      });
      break;
    } catch (execErr) {
      const errMsg = execErr instanceof Error ? execErr.message : String(execErr);
      attempts.push({
        attempt: attemptIdx,
        sql: guard.normalizedSql,
        astPassed: true,
        astMessage: guard.reason,
        executionSuccess: false,
        errorMessage: errMsg,
        durationMs: Date.now() - attemptStart,
      });
      repairContext = {
        failedSql: guard.normalizedSql,
        errorMessage: errMsg,
      };
      finalError = errMsg;
    }
  }

  const summary =
    finalStatus === 'success'
      ? await generateBusinessSummary(
          question,
          currentPlan?.sql ?? '',
          finalRows,
          currentPlan?.reasoning
        )
      : finalError ?? '查询未能完成执行。';

  // Ensure chartConfig keys match returned columns safely
  let resolvedChartType: ChartType = currentPlan?.chartType ?? 'table';
  const resolvedChartConfig: ChartConfig = currentPlan?.chartConfig ?? {
    xKey: finalColumns[0] ?? '',
    yKeys: finalColumns.slice(1),
    title: question,
  };

  if (finalStatus === 'success' && finalRows.length > 0 && finalColumns.length > 0) {
    if (!resolvedChartConfig.xKey || !finalColumns.includes(resolvedChartConfig.xKey)) {
      resolvedChartConfig.xKey = finalColumns[0];
    }
    const validY = resolvedChartConfig.yKeys.filter((k) => finalColumns.includes(k));
    if (validY.length === 0) {
      const numericCols = finalColumns.filter((col) => {
        if (col === resolvedChartConfig.xKey && finalColumns.length > 1) return false;
        const sampleVal = finalRows[0]?.[col];
        return typeof sampleVal === 'number' || (!isNaN(Number(sampleVal)) && sampleVal !== null && sampleVal !== '');
      });
      resolvedChartConfig.yKeys = numericCols;
    } else {
      resolvedChartConfig.yKeys = validY;
    }
    if (
      resolvedChartType !== 'table' &&
      resolvedChartType !== 'kpi' &&
      resolvedChartConfig.yKeys.length === 0
    ) {
      resolvedChartType = 'table';
    }
  } else if (finalRows.length === 0) {
    resolvedChartType = 'table';
  }

  const repairOutcome = finalStatus === 'success' && hasEffectiveData(finalRows) ? 'success' : finalStatus === 'success' ? 'error' : finalStatus;
  const selfCorrectionCount = countEffectiveRepairs(attempts, repairOutcome);
  const resultPayload: QueryResultPayload = {
    id: queryId,
    dataSourceId: dataSource.id,
    question,
    status: finalStatus,
    errorMessage: finalError,
    finalSql: currentPlan?.sql ?? '',
    columns: finalColumns,
    rows: finalRows,
    rowCount: finalRows.length,
    truncated: finalTruncated,
    chartType: resolvedChartType,
    chartConfig: resolvedChartConfig,
    summary,
    trace: {
      retrieval: retrievalCtx.trace,
      reasoning: currentPlan?.reasoning ?? '',
      attempts,
      selfCorrectionCount,
      securityStatus,
      securityDetail,
      blockReason,
      totalDurationMs: Date.now() - startedAt,
    },
    createdAt: new Date().toISOString(),
    ...(options.clarify ? { clarifyHandling: options.clarify } : {}),
  };

  if (options.saveHistory !== false) {
    await saveQueryHistory(resultPayload);
  }
  return resultPayload;
}

export interface CalibrationSuggestion {
  terms: Array<{
    term: string;
    aliases: string[];
    definition: string;
    sqlFormula: string;
  }>;
  examples: Array<{
    question: string;
    sql: string;
    tablesUsed: string[];
    notes: string;
  }>;
}

export async function suggestCalibrationFromSchema(
  dataSource: DataSourceRecord
): Promise<CalibrationSuggestion> {
  const blockedSet = new Set(dataSource.blockedTables.map((t) => t.toLowerCase()));
  const allowedTables = dataSource.tables
    .filter((t) => !blockedSet.has(t.name.toLowerCase()))
    .slice(0, 20);

  if (allowedTables.length === 0) {
    throw new Error('当前数据源没有可用于分析的授权表结构。');
  }

  const schemaSummary = allowedTables
    .map((t) => {
      const cols = t.columns
        .slice(0, 25)
        .map((c) => `${c.name} (${c.type}${c.comment ? `: ${c.comment}` : ''})`)
        .join(', ');
      return `- ${t.name}${t.comment ? ` (${t.comment})` : ''}: ${cols}`;
    })
    .join('\n');

  const dialectName = dialectLabel(dataSource.dialect);

  const rawText = await generateJsonContent({
    prompt: `数据库方言：${dialectName}
表结构摘要：
${schemaSummary}`,
    systemInstruction: `你是一位资深 BI 语义建模师。请根据提供的 ${dialectName} 数据库表结构与注释，为非技术业务人员推荐 3 条最实用的「业务术语口径」和 3 条最常用的「标准只读 SELECT SQL 示例」。
要求：
1. 所有术语定义与 SQL 必须严格使用上面提供的真实表名与字段名，不得虚构字段。
2. 所有示例 SQL 必须是合法的 ${dialectName} 单条 SELECT 语句并带合理 LIMIT。`,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        terms: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              term: { type: Type.STRING },
              aliases: { type: Type.ARRAY, items: { type: Type.STRING } },
              definition: { type: Type.STRING },
              sqlFormula: { type: Type.STRING },
            },
            required: ['term', 'aliases', 'definition', 'sqlFormula'],
          },
        },
        examples: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              question: { type: Type.STRING },
              sql: { type: Type.STRING },
              tablesUsed: { type: Type.ARRAY, items: { type: Type.STRING } },
              notes: { type: Type.STRING },
            },
            required: ['question', 'sql', 'tablesUsed', 'notes'],
          },
        },
      },
      required: ['terms', 'examples'],
    },
  });

  const parsed = JSON.parse(rawText) as Partial<CalibrationSuggestion>;
  const safeExamples = (parsed.examples ?? []).filter((ex) => {
    const check = validateReadOnlySql(ex.sql, dataSource.dialect, dataSource.blockedTables);
    return check.allowed;
  });

  return {
    terms: Array.isArray(parsed.terms) ? parsed.terms.slice(0, 5) : [],
    examples: safeExamples.slice(0, 5),
  };
}

