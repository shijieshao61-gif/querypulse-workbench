import assert from 'node:assert/strict';
import type { GlossaryTerm, SqlExample, TableSchema } from '../src/types.ts';
import { retrieveCalibrationContext } from '../server/ragEngine.ts';
import { validateReadOnlySql } from '../server/sqlGuard.ts';
import {
  buildNoDataSummary,
  countEffectiveRepairs,
  hasEffectiveData,
  isBlankResult,
  normalizeSqlForComparison,
} from '../server/querySignals.ts';
import { buildClarifyPromptBlock, normalizeClarification } from '../server/clarify.ts';
import {
  FIXED_QUERIES,
  findFixedQuery,
  listFixedQuestions,
  renderFixedSummary,
} from '../server/fixedQueries.ts';

let passed = 0;
const failures: string[] = [];

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failures.push(`${name}: ${message}`);
    console.error(`  FAIL  ${name}\n        ${message}`);
  }
}

console.log('\n[1] SQL 安全网关');

test('允许单条只读 SELECT', () => {
  const result = validateReadOnlySql('SELECT COUNT(*) AS cnt FROM fact_orders', 'sqlite');
  assert.equal(result.allowed, true);
});

test('允许只读 WITH CTE', () => {
  const result = validateReadOnlySql(
    'WITH t AS (SELECT user_id, SUM(pay_amount) AS gmv FROM fact_orders GROUP BY user_id) SELECT * FROM t',
    'sqlite'
  );
  assert.equal(result.allowed, true);
});

test('拦截 UPDATE 写操作', () => {
  const result = validateReadOnlySql('UPDATE fact_orders SET pay_amount = 1', 'sqlite');
  assert.equal(result.allowed, false);
  assert.match(result.reason, /只读安全拦截/);
});

test('拦截 DELETE 写操作', () => {
  const result = validateReadOnlySql('DELETE FROM fact_orders', 'postgresql');
  assert.equal(result.allowed, false);
});

test('拦截多语句注入', () => {
  const result = validateReadOnlySql('SELECT * FROM fact_orders; DROP TABLE fact_orders;', 'sqlite');
  assert.equal(result.allowed, false);
});

test('拦截受保护敏感表', () => {
  const result = validateReadOnlySql(
    'SELECT phone_number FROM sec_user_credentials',
    'sqlite',
    ['sec_user_credentials']
  );
  assert.equal(result.allowed, false);
  assert.match(result.reason, /敏感表访问拦截/);
});

test('拦截系统元数据表', () => {
  const result = validateReadOnlySql('SELECT * FROM sqlite_master', 'sqlite');
  assert.equal(result.allowed, false);
  assert.match(result.reason, /系统元数据表/);
});

test('拦截 MySQL 延时函数 SLEEP', () => {
  const result = validateReadOnlySql('SELECT SLEEP(5)', 'mysql');
  assert.equal(result.allowed, false);
});

console.log('\n[2] 术语与示例召回');

const tables: TableSchema[] = [
  {
    name: 'fact_orders',
    comment: '订单事实表',
    columns: [
      { name: 'order_id', type: 'INTEGER', comment: '订单ID' },
      { name: 'pay_amount', type: 'REAL', comment: '实付金额' },
      { name: 'order_status', type: 'TEXT', comment: '订单状态' },
    ],
  },
  {
    name: 'sec_user_credentials',
    comment: '敏感凭据表',
    columns: [{ name: 'phone_number', type: 'TEXT', comment: '手机号' }],
  },
];

const glossary: GlossaryTerm[] = [
  {
    id: 'term-gmv',
    dataSourceId: 'test',
    term: 'GMV',
    aliases: ['销售额', '成交额'],
    definition: '非取消订单实付金额总和',
    sqlFormula: "SUM(CASE WHEN order_status != 'cancelled' THEN pay_amount ELSE 0 END)",
    status: 'active',
    updatedAt: new Date(0).toISOString(),
  },
];

const examples: SqlExample[] = [
  {
    id: 'ex-monthly',
    dataSourceId: 'test',
    question: '最近6个月每月的销售额趋势',
    sql: "SELECT strftime('%Y-%m', created_at) AS month, SUM(pay_amount) AS gmv FROM fact_orders GROUP BY 1",
    tablesUsed: ['fact_orders'],
    notes: 'GMV 排除取消订单',
    status: 'active',
    updatedAt: new Date(0).toISOString(),
  },
];

test('按业务别名召回 GMV 口径', () => {
  const ctx = retrieveCalibrationContext('最近几个月销售额趋势如何？', tables, ['sec_user_credentials'], glossary, examples);
  assert.ok(ctx.matchedGlossary.some((item) => item.id === 'term-gmv'));
});

test('召回相关标准 SQL 示例', () => {
  const ctx = retrieveCalibrationContext('最近6个月每月的销售额趋势', tables, ['sec_user_credentials'], glossary, examples);
  assert.ok(ctx.matchedExamples.some((item) => item.id === 'ex-monthly'));
});

test('敏感表不会进入授权 Schema 上下文', () => {
  const ctx = retrieveCalibrationContext('查手机号', tables, ['sec_user_credentials'], glossary, examples);
  assert.equal(ctx.allowedTables.some((table) => table.name === 'sec_user_credentials'), false);
});

console.log('\n[3] 自愈计数与空结果反馈');

test('重复生成相同 SQL 不计为有效修复', () => {
  const count = countEffectiveRepairs(
    [
      { sql: "SELECT SUM(pay_amount) FROM fact_orders WHERE created_at LIKE '2024%'" },
      { sql: "SELECT SUM(pay_amount) FROM fact_orders WHERE created_at LIKE '2024%';" },
    ],
    'success'
  );
  assert.equal(count, 0);
});

test('重试后 SQL 实际变化且成功才计为修复', () => {
  const count = countEffectiveRepairs(
    [
      { sql: 'SELECT wrong_column FROM fact_orders' },
      { sql: 'SELECT pay_amount FROM fact_orders' },
    ],
    'success'
  );
  assert.equal(count, 1);
});

test('最终未成功不计为有效修复', () => {
  const count = countEffectiveRepairs(
    [{ sql: 'SELECT a FROM t' }, { sql: 'SELECT b FROM t' }],
    'error'
  );
  assert.equal(count, 0);
});

test('空白与全 NULL 结果可识别，数值 0 属于有效数据', () => {
  assert.equal(isBlankResult([]), true);
  assert.equal(isBlankResult([{ gmv: null }]), true);
  assert.equal(hasEffectiveData([{ gmv: 0 }]), true);
});

test('空结果说明优先展示模型给出的数据范围原因', () => {
  const summary = buildNoDataSummary('库内数据仅覆盖 2026-01-02 ~ 2026-11-27，2024 年无数据。');
  assert.match(summary, /2026-01-02/);
});

test('SQL 归一化忽略注释、空白与末尾分号', () => {
  assert.equal(
    normalizeSqlForComparison('SELECT  a\nFROM t; -- note'),
    normalizeSqlForComparison('select a from t')
  );
});

console.log('\n[4] 反问澄清');

test('只有明确要反问且带问句时才生成澄清', () => {
  assert.equal(
    normalizeClarification({ needClarification: false, clarifyQuestion: '您指哪段时间？' }),
    null
  );
  assert.equal(normalizeClarification({ needClarification: true, clarifyQuestion: '  ' }), null);
  const c = normalizeClarification({
    needClarification: true,
    clarifyQuestion: ' 您指哪个时间段？ ',
    clarifyReason: ' 时间范围不明确 ',
    clarifyOptions: ['近7天', '本月'],
  });
  assert.equal(c?.question, '您指哪个时间段？');
  assert.equal(c?.reason, '时间范围不明确');
  assert.deepEqual(c?.options, ['近7天', '本月']);
});

test('反问选项去重、去空、最多 4 个并截断', () => {
  const c = normalizeClarification({
    needClarification: true,
    clarifyQuestion: 'q',
    clarifyOptions: ['A', ' A ', '', 'B', 'C', 'x'.repeat(100), 'D', 'E', 123],
  });
  assert.equal(c?.options.length, 4);
  assert.deepEqual(c?.options.slice(0, 3), ['A', 'B', 'C']);
  assert.equal(c?.options[3].length, 60);
});

test('用户已回答澄清时提示词要求直接查询、不再反问', () => {
  const block = buildClarifyPromptBlock(
    { question: '您指哪个时间段？', answer: '近7天' },
    true
  );
  assert.match(block, /用户回答：近7天/);
  assert.match(block, /不要再反问/);
});

test('用户跳过澄清时提示词要求按默认理解查询并写明假设', () => {
  const block = buildClarifyPromptBlock({ question: '您指哪个时间段？', skipped: true }, true);
  assert.match(block, /用户选择不回答/);
  assert.match(block, /假设/);
});

test('关闭反问时给出“直接查询”的说明；正常模式返回空串', () => {
  assert.match(buildClarifyPromptBlock(undefined, false), /关闭反问/);
  assert.equal(buildClarifyPromptBlock(undefined, true), '');
});

console.log('\n[5] 常用问题固定查询');

const sandboxDs = { id: 'sandbox-ecommerce', isBuiltIn: true, databaseName: undefined };
const jdDs = { id: 'ds-jd', isBuiltIn: false, databaseName: 'jd_ops' };

test('常用问题共 20 条且按数据源分配', () => {
  assert.equal(FIXED_QUERIES.length, 20);
  assert.equal(listFixedQuestions(sandboxDs).length, 7);
  assert.equal(listFixedQuestions(jdDs).length, 7);
  assert.equal(listFixedQuestions({ id: 'ds-ec', isBuiltIn: false, databaseName: 'ecom_ops' }).length, 6);
  assert.equal(listFixedQuestions({ id: 'ds-x', isBuiltIn: false, databaseName: 'other' }).length, 0);
});

test('问题文字只有完全一致（忽略标点空格大小写）才命中固定查询', () => {
  const hit = findFixedQuery('11月的gmv是多少', sandboxDs);
  assert.equal(hit?.id, 'F-SB-01');
  const hit2 = findFixedQuery('  11月的 GMV 是多少? ', sandboxDs);
  assert.equal(hit2?.id, 'F-SB-01');
  assert.equal(findFixedQuery('11月的GMV环比增长了多少', sandboxDs), undefined);
  assert.equal(findFixedQuery('11月的 GMV 是多少？', jdDs), undefined);
});

test('固定查询 SQL 全部通过只读 AST 校验', () => {
  for (const fixed of FIXED_QUERIES) {
    const dialect = fixed.dataSourceKey === 'sandbox-ecommerce' ? 'sqlite' : 'mysql';
    const guard = validateReadOnlySql(fixed.sql, dialect);
    assert.equal(guard.allowed, true, `${fixed.id}: ${guard.reason}`);
  }
});

test('固定结论模板按行填充数字与首尾行', () => {
  const text = renderFixedSummary(
    '共 {rows} 个月，从 {first.month} 的 {first.gmv} 元到 {last.month} 的 {last.gmv} 元。',
    [
      { month: '2026-07', gmv: 12345.67 },
      { month: '2026-11', gmv: 9999 },
    ]
  );
  assert.equal(text, '共 2 个月，从 2026-07 的 12,345.67 元到 2026-11 的 9999 元。');
});

console.log(`\n测试完成：${passed} 通过，${failures.length} 失败`);
if (failures.length > 0) {
  process.exit(1);
}
