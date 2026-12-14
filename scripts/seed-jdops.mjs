/**
 * 把 project2-text2sql 的指标语义层（metrics.json）与示例库（fewshot.jsonl）
 * 导入 QueryPulse 的「术语与示例校准」里，并注册 jd_ops 这个真实 MySQL 数据源。
 *
 * 用法：先启动服务（npm run dev 或 node server.ts），再执行
 *   node scripts/seed-jdops.mjs <project2-text2sql 目录>
 * 也可用环境变量 P2_DIR 指定目录、用 QP_API 指定服务地址。
 */
import fs from 'node:fs';
import path from 'node:path';

const API = process.env.QP_API ?? 'http://127.0.0.1:3000';
const P2 = process.env.P2_DIR ?? process.argv[2] ?? '';
if (!P2 || !fs.existsSync(path.join(P2, 'data/metrics.json'))) {
  console.error('找不到 project2-text2sql 目录（需要其中的 data/metrics.json 与 data/fewshot.jsonl）。');
  console.error('用法：node scripts/seed-jdops.mjs <project2-text2sql 目录>');
  process.exit(1);
}

async function api(method, url, body) {
  const res = await fetch(`${API}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${method} ${url} -> ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
  return data;
}

const metrics = JSON.parse(fs.readFileSync(path.join(P2, 'data/metrics.json'), 'utf8'));
const fewshot = fs
  .readFileSync(path.join(P2, 'data/fewshot.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));

/* ---------- 1. 数据源 ---------- */
const list = await api('GET', '/api/datasources');
let ds = list.dataSources.find((d) => d.databaseName === 'jd_ops');
if (!ds) {
  const created = await api('POST', '/api/datasources', {
    name: '京东店铺经营库 jd_ops（真实 MySQL）',
    dialect: 'mysql',
    host: '127.0.0.1',
    port: 3306,
    databaseName: 'jd_ops',
    username: 'root',
    password: process.env.MYSQL_PWD ?? 'root',
    ssl: false,
    blockedTables: [],
  });
  ds = created.dataSource;
  console.log(`已注册数据源：${ds.name}  id=${ds.id}  表数=${ds.tables?.length}`);
} else {
  console.log(`数据源已存在：${ds.name}  id=${ds.id}`);
}

/* ---------- 2. 术语（指标 + 时间口径） ---------- */
const existingTerms = (
  await api('GET', `/api/glossary?dataSourceId=${encodeURIComponent(ds.id)}&includeDrafts=1`)
).terms;
const existingTermByName = new Map(existingTerms.map((t) => [t.term, t]));

const termsToAdd = [];

for (const [name, m] of Object.entries(metrics.metrics)) {
  termsToAdd.push({
    dataSourceId: ds.id,
    term: name,
    aliases: m.aliases ?? [],
    definition: m.note ?? `${name} 的标准计算口径`,
    sqlFormula: m.sql,
    status: 'active',
  });
}

const timeAliases = {
  最新一天: ['昨天', '今天', '当日', '当天', '最新一天', '最新数据', '最近一天'],
  本月: ['这个月', '本月', '当月'],
  上月: ['上个月', '上月'],
  去年同月: ['去年同期', '去年同月'],
  近30天: ['最近30天', '近30天', '最近一个月'],
  环比: ['环比', '比上个月'],
  同比: ['同比', '比去年同期'],
};

for (const [k, v] of Object.entries(metrics.time_rules)) {
  termsToAdd.push({
    dataSourceId: ds.id,
    term: `时间口径：${k}`,
    aliases: timeAliases[k] ?? [],
    definition: `提问涉及「${k}」时的时间过滤口径`,
    sqlFormula: v,
    status: 'active',
  });
}

let addedTerms = 0;
for (const t of termsToAdd) {
  const existing = existingTermByName.get(t.term);
  await api('POST', '/api/glossary', existing ? { ...t, id: existing.id } : t);
  addedTerms++;
}
console.log(`术语：已写入/升级为生效 ${addedTerms} 条（共 ${termsToAdd.length} 条候选）`);

/* 覆盖 project2 中会误导模型的旧口径（硬编码月份、目标值被日明细重复累加） */
const overrides = [
  {
    term: '时间口径：本月',
    aliases: ['这个月', '本月', '当月'],
    definition: '以数据最新日期所在月为本月（数据有延迟时以此为准）。',
    sqlFormula:
      'dim_date.year = YEAR((SELECT MAX(full_date) FROM dim_date)) AND dim_date.month = MONTH((SELECT MAX(full_date) FROM dim_date))',
  },
  {
    term: '时间口径：上月',
    aliases: ['上个月', '上月'],
    definition: '数据最新日期所在月的上一个月。',
    sqlFormula:
      'dim_date.year = YEAR(DATE_SUB((SELECT MAX(full_date) FROM dim_date), INTERVAL 1 MONTH)) AND dim_date.month = MONTH(DATE_SUB((SELECT MAX(full_date) FROM dim_date), INTERVAL 1 MONTH))',
  },
  {
    term: '时间口径：去年同月',
    aliases: ['去年同期', '去年同月'],
    definition: '数据最新日期所在年份的上一年的同一个月。',
    sqlFormula:
      'dim_date.year = YEAR((SELECT MAX(full_date) FROM dim_date)) - 1 AND dim_date.month = MONTH((SELECT MAX(full_date) FROM dim_date))',
  },
  {
    term: '月目标达成率',
    aliases: ['达成率', '目标达成率'],
    definition:
      '某月 GMV ÷ 该月目标 × 100。dim_target 是月粒度，必须先把明细按年+月聚合再与目标表 JOIN，禁止把日明细直接和 dim_target 连接（会把 month_target 按天数重复累加）。',
    sqlFormula:
      'WITH m AS (SELECT d.year, d.month, SUM(f.gmv) AS gmv FROM fact_daily_sku f JOIN dim_date d ON f.date_key = d.date_key GROUP BY d.year, d.month) SELECT m.year, m.month, ROUND(m.gmv / NULLIF(t.month_target, 0) * 100, 2) AS achievement_rate_pct FROM m JOIN dim_target t ON t.year = m.year AND t.month = m.month',
  },
  {
    term: '季度GMV达成率',
    aliases: ['季度达成率', '季度目标达成率', '每个季度达成率'],
    definition:
      '季度内各月 GMV 之和 ÷ 季度内各月目标之和 × 100。先把月度实际和月度目标按「年+季度+月」对齐聚合，再汇总到季度；禁止把明细行直接与目标表 JOIN。',
    sqlFormula:
      'WITH m AS (SELECT d.year, d.quarter, d.month, SUM(f.gmv) AS gmv FROM fact_daily_sku f JOIN dim_date d ON f.date_key = d.date_key GROUP BY d.year, d.quarter, d.month) SELECT m.year, m.quarter, ROUND(SUM(m.gmv) / NULLIF(SUM(t.month_target), 0) * 100, 2) AS achievement_rate_pct FROM m JOIN dim_target t ON t.year = m.year AND t.month = m.month GROUP BY m.year, m.quarter',
  },
];

for (const o of overrides) {
  const existing = existingTermByName.get(o.term);
  await api('POST', '/api/glossary', {
    ...o,
    dataSourceId: ds.id,
    status: 'active',
    ...(existing ? { id: existing.id } : {}),
  });
}
console.log(`术语覆盖：${overrides.length} 条`);

/* ---------- 3. 标准 SQL 示例 ---------- */
const existingExamples = (
  await api('GET', `/api/examples?dataSourceId=${encodeURIComponent(ds.id)}&includeDrafts=1`)
).examples;
const existingExampleByQuestion = new Map(existingExamples.map((e) => [e.question, e]));

let addedExamples = 0;
for (const ex of fewshot) {
  const existing = existingExampleByQuestion.get(ex.question);
  await api('POST', '/api/examples', {
    ...(existing ? { id: existing.id } : {}),
    dataSourceId: ds.id,
    question: ex.question,
    sql: ex.sql,
    tablesUsed: [],
    notes: '由 project2-text2sql 示例库导入',
    status: 'active',
  });
  addedExamples++;
}
console.log(`示例：已写入/升级为生效 ${addedExamples} 条（共 ${fewshot.length} 条候选）`);
console.log('完成。');
