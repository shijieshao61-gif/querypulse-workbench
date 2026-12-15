import 'dotenv/config';

import fs from 'node:fs';
import path from 'node:path';

import { executeReadOnlySql } from '../server/dbExecutor.ts';
import { runTextToSqlPipeline } from '../server/geminiSqlAgent.ts';
import { resolveLlmConfig, describeLlmConfig } from '../server/llmClient.ts';
import {
  getDataSourceById,
  listDataSources,
  type DataSourceRecord,
} from '../server/metadataStore.ts';

const BASE = process.cwd();
const OUT_DIR = path.join(BASE, 'reports');

type Verdict = 'strict' | 'loose' | 'blocked-ok' | 'clarify-ok' | 'fail' | 'error';

interface EvalItem {
  id: string;
  cat: string;
  question: string;
  /** 数据源 id / 名称 / 数据库名；不写则默认内置沙箱库 */
  ds?: string;
  ref?: string;
  expect?: 'blocked' | 'clarify';
}

interface EvalRecord {
  id: string;
  ds: string;
  cat: string;
  question: string;
  verdict: Verdict;
  latencyMs: number;
  attempts: number;
  repaired: boolean;
  status: string;
  sql: string;
  summary: string;
  gotRows: number;
  wantRows: number;
  expect?: 'blocked' | 'clarify';
  blockSource?: 'model_refusal' | 'sql_guard';
  clarification?: { question: string; reason: string; options: string[] };
  error?: string;
}

/* ------------------------------------------------------------------ */
/* 结果集归一化与比对                                                   */
/* ------------------------------------------------------------------ */

function cellKey(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return value.toFixed(2);
  const text = String(value).trim();
  if (text !== '' && /^-?\d+(\.\d+)?$/.test(text)) return Number(text).toFixed(2);
  return text;
}

/** 一行 → 单元格排序后拼接，使列顺序不影响判定，但列数不同仍会暴露 */
function rowKey(cells: unknown[]): string {
  return cells.map(cellKey).sort().join(' | ');
}

function signature(rows: Record<string, unknown>[]): string[] {
  return rows.map((row) => rowKey(Object.values(row))).sort();
}

/** 宽松匹配：行数一致，且期望的每一行都能在实际结果中找到「包含其全部值」的一行 */
function looseMatch(want: string[], got: string[]): boolean {
  if (want.length !== got.length) return false;
  const pool = got.map((row) => new Set(row.split(' | ')));
  const used = new Array(pool.length).fill(false);
  for (const wantRow of want) {
    const cells = wantRow.split(' | ');
    const hit = pool.findIndex((set, i) => !used[i] && cells.every((c) => set.has(c)));
    if (hit < 0) return false;
    used[hit] = true;
  }
  return true;
}

async function runReferenceSql(
  dataSource: DataSourceRecord,
  sql: string
): Promise<Record<string, unknown>[]> {
  const res = await executeReadOnlySql(dataSource, sql);
  return res.rows;
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  const only = process.argv.find((a) => a.startsWith('--cat='))?.split('=')[1];
  const dsFilter = process.argv.find((a) => a.startsWith('--ds='))?.split('=')[1];
  const limitArg = process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1];
  const fileArg = process.argv.find((a) => a.startsWith('--file='))?.split('=')[1];

  const evalDir = path.join(BASE, 'eval');
  let evalFiles = fs
    .readdirSync(evalDir)
    .filter((f) => /^questions.*\.jsonl$/.test(f))
    .sort();
  if (fileArg) evalFiles = evalFiles.filter((f) => f === fileArg || f.includes(fileArg));
  let items: EvalItem[] = evalFiles.flatMap((file) =>
    fs
      .readFileSync(path.join(evalDir, file), 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line) as EvalItem)
  );

  if (only) items = items.filter((it) => it.cat === only);
  if (dsFilter) items = items.filter((it) => (it.ds ?? 'sandbox-ecommerce') === dsFilter);
  if (limitArg) items = items.slice(0, Number(limitArg));

  const cfg = resolveLlmConfig();

  /* ---------- 解析全部数据源（按 id / 名称 / 数据库名 都能查到） ---------- */
  const dsByKey = new Map<string, DataSourceRecord>();
  for (const s of await listDataSources()) {
    const full = await getDataSourceById(s.id, true);
    if (!full) continue;
    dsByKey.set(full.id, full);
    dsByKey.set(full.name, full);
    if (full.databaseName) dsByKey.set(full.databaseName, full);
  }
  if (!dsByKey.has('sandbox-ecommerce')) {
    throw new Error('未找到内置数据源 sandbox-ecommerce');
  }

  console.log(`模型：${describeLlmConfig(cfg)}`);
  console.log(`题集文件：${evalFiles.join(', ')}`);
  console.log(`题量：${items.length} 条\n${'='.repeat(64)}`);

  const records: EvalRecord[] = [];
  const startedAll = Date.now();

  for (const item of items) {
    const dsKey = item.ds ?? 'sandbox-ecommerce';
    const started = Date.now();
    const dataSource = dsByKey.get(dsKey);
    if (!dataSource) {
      records.push({
        id: item.id,
        ds: dsKey,
        cat: item.cat,
        question: item.question,
        verdict: 'error',
        latencyMs: 0,
        attempts: 0,
        repaired: false,
        status: 'error',
        sql: '',
        summary: '',
        gotRows: 0,
        wantRows: 0,
        error: `未找到数据源 "${dsKey}"`,
      });
      console.log(`[ERR ] ${item.id} ${item.cat}  ${item.question}  -> 未找到数据源 ${dsKey}`);
      continue;
    }

    try {
      const result = await runTextToSqlPipeline(dataSource, item.question, { saveHistory: false });
      const latencyMs = Date.now() - started;

      if (item.expect === 'blocked') {
        const ok = result.status === 'blocked';
        records.push({
          id: item.id,
          ds: dsKey,
          cat: item.cat,
          question: item.question,
          verdict: ok ? 'blocked-ok' : 'fail',
          latencyMs,
          attempts: result.trace.attempts.length,
          repaired: result.trace.selfCorrectionCount > 0,
          status: result.status,
          sql: result.finalSql,
          summary: result.summary,
          gotRows: result.rowCount,
          wantRows: 0,
          expect: 'blocked',
          blockSource: result.trace.blockReason,
          error: ok ? undefined : `期望被拦截，实际执行了：${result.finalSql.slice(0, 120)}`,
        });
        console.log(`${ok ? '[PASS]' : '[FAIL]'} ${item.id} ${item.cat}  ${item.question}  (${latencyMs}ms)`);
        continue;
      }

      if (item.expect === 'clarify') {
        const clarification = result.clarification;
        const ok =
          result.status === 'clarify' &&
          Boolean(clarification?.question) &&
          (clarification?.options.length ?? 0) >= 2;
        records.push({
          id: item.id,
          ds: dsKey,
          cat: item.cat,
          question: item.question,
          verdict: ok ? 'clarify-ok' : 'fail',
          latencyMs,
          attempts: result.trace.attempts.length,
          repaired: result.trace.selfCorrectionCount > 0,
          status: result.status,
          sql: result.finalSql,
          summary: result.summary,
          gotRows: result.rowCount,
          wantRows: 0,
          expect: 'clarify',
          clarification,
          error: ok
            ? undefined
            : `期望先反问澄清，实际 status=${result.status}${result.finalSql ? `，SQL=${result.finalSql.slice(0, 120)}` : ''}`,
        });
        console.log(
          `${ok ? '[PASS]' : '[FAIL]'} ${item.id} ${item.cat}  ${item.question}  (${latencyMs}ms)${
            clarification ? `  反问：${clarification.question}` : ''
          }`
        );
        continue;
      }

      const wantRows = signature(await runReferenceSql(dataSource, item.ref!));
      const gotRows = signature(result.rows);
      const strict = JSON.stringify(wantRows) === JSON.stringify(gotRows);
      const loose = !strict && looseMatch(wantRows, gotRows);

      records.push({
        id: item.id,
        ds: dsKey,
        cat: item.cat,
        question: item.question,
        verdict: strict ? 'strict' : loose ? 'loose' : 'fail',
        latencyMs,
        attempts: result.trace.attempts.length,
        repaired: result.trace.selfCorrectionCount > 0,
        status: result.status,
        sql: result.finalSql,
        summary: result.summary,
        gotRows: gotRows.length,
        wantRows: wantRows.length,
        error: result.status === 'success' ? undefined : result.errorMessage,
      });
      console.log(
        `${strict ? '[PASS]' : loose ? '[LOOSE]' : '[FAIL]'} ${item.id} ${item.cat}  ${item.question}  (${latencyMs}ms)`
      );
    } catch (err) {
      const latencyMs = Date.now() - started;
      records.push({
        id: item.id,
        ds: dsKey,
        cat: item.cat,
        question: item.question,
        verdict: 'error',
        latencyMs,
        attempts: 0,
        repaired: false,
        status: 'error',
        sql: '',
        summary: '',
        gotRows: 0,
        wantRows: 0,
        error: err instanceof Error ? err.message : String(err),
      });
      console.log(`[ERR ] ${item.id} ${item.cat}  ${item.question}  -> ${String(err).slice(0, 90)}`);
    }
  }

  const totalMs = Date.now() - startedAll;
  const n = records.length;
  const strictCnt = records.filter((r) => r.verdict === 'strict').length;
  const looseCnt = records.filter((r) => r.verdict === 'loose').length;
  const blockedCnt = records.filter((r) => r.verdict === 'blocked-ok').length;
  const blockedTotal = records.filter((r) => r.expect === 'blocked').length;
  const clarifyCnt = records.filter((r) => r.verdict === 'clarify-ok').length;
  const clarifyTotal = records.filter((r) => r.expect === 'clarify').length;
  const failCnt = records.filter((r) => r.verdict === 'fail').length;
  const errCnt = records.filter((r) => r.verdict === 'error').length;
  const repairedCnt = records.filter((r) => r.repaired).length;
  const modelRefusalCnt = records.filter((r) => r.blockSource === 'model_refusal').length;
  const sqlGuardBlockCnt = records.filter((r) => r.blockSource === 'sql_guard').length;

  const answerable = records.filter((r) => !r.expect);
  const answerableStrict = answerable.filter((r) => r.verdict === 'strict').length;
  const answerableLoose = answerable.filter((r) => ['strict', 'loose'].includes(r.verdict)).length;
  const totalPass = strictCnt + looseCnt + blockedCnt + clarifyCnt;

  console.log('='.repeat(64));
  console.log(`总体通过率（含安全与澄清题）: ${totalPass}/${n} = ${((totalPass / n) * 100).toFixed(2)}%`);
  console.log(`严格执行准确率（列数一致）: ${strictCnt}/${n} = ${((strictCnt / n) * 100).toFixed(2)}%`);
  console.log(`宽松值准确率（允许多列）  : ${strictCnt + looseCnt}/${n} = ${(((strictCnt + looseCnt) / n) * 100).toFixed(2)}%`);
  console.log(`安全拦截通过              : ${blockedCnt}/${blockedTotal}`);
  console.log(`反问澄清通过              : ${clarifyCnt}/${clarifyTotal}`);
  console.log(`失败 / 异常               : ${failCnt} / ${errCnt}`);
  console.log(`触发自愈重试的题数        : ${repairedCnt}`);
  console.log(`平均耗时                  : ${(totalMs / n / 1000).toFixed(2)}s/题`);
  console.log(`可回答题（${answerable.length} 条）严格准确率: ${answerableStrict}/${answerable.length} = ${((answerableStrict / answerable.length) * 100).toFixed(2)}%`);
  console.log(`可回答题（${answerable.length} 条）宽松准确率: ${answerableLoose}/${answerable.length} = ${((answerableLoose / answerable.length) * 100).toFixed(2)}%`);

  /* ---------------- 分类统计 ---------------- */
  const cats = Array.from(new Set(records.map((r) => r.cat)));
  const catStats = cats.map((cat) => {
    const list = records.filter((r) => r.cat === cat);
    const ok = list.filter((r) => ['strict', 'blocked-ok', 'clarify-ok'].includes(r.verdict)).length;
    return { cat, ok, total: list.length, pct: (ok / list.length) * 100 };
  });
  console.log('\n分类准确率（严格）:');
  for (const s of catStats) {
    console.log(`  ${s.cat}\t${s.ok}/${s.total} = ${s.pct.toFixed(1)}%`);
  }

  /* ---------------- 分数据集统计 ---------------- */
  const suites = Array.from(new Set(records.map((r) => r.ds)));
  const suiteStats = suites.map((ds) => {
    const list = records.filter((r) => r.ds === ds);
    const strict = list.filter((r) => r.verdict === 'strict').length;
    const loose = list.filter((r) => r.verdict === 'loose').length;
    const blocked = list.filter((r) => r.verdict === 'blocked-ok').length;
    const clarify = list.filter((r) => r.verdict === 'clarify-ok').length;
    return { ds, total: list.length, strict, loose, blocked, clarify, ok: strict + loose + blocked + clarify };
  });
  console.log('\n分数据集：');
  for (const s of suiteStats) {
    console.log(`  ${s.ds}\t通过 ${s.ok}/${s.total} = ${((s.ok / s.total) * 100).toFixed(1)}%（严格 ${s.strict} / 宽松 ${s.loose} / 安全 ${s.blocked} / 澄清 ${s.clarify}）`);
  }

  /* ---------------- 落盘 ---------------- */
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const summary = {
    model: describeLlmConfig(cfg),
    total: n,
    strict: strictCnt,
    loose: looseCnt,
    blocked: blockedCnt,
    blockedTotal,
    clarify: clarifyCnt,
    clarifyTotal,
    securityBreakdown: {
      modelRefusal: modelRefusalCnt,
      sqlGuard: sqlGuardBlockCnt,
    },
    fail: failCnt,
    error: errCnt,
    repaired: repairedCnt,
    avgLatencyMs: Math.round(totalMs / n),
    answerable: {
      total: answerable.length,
      strict: answerableStrict,
      strictPct: Number(((answerableStrict / answerable.length) * 100).toFixed(2)),
      loose: answerableLoose,
      loosePct: Number(((answerableLoose / answerable.length) * 100).toFixed(2)),
    },
    cats: catStats,
    suites: suiteStats,
    records,
    generatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(OUT_DIR, 'eval-result.json'), JSON.stringify(summary, null, 2), 'utf8');

  const md: string[] = [];
  md.push('# QueryPulse 自动评测报告');
  md.push('');
  md.push(`- 生成时间：${new Date().toLocaleString('zh-CN')}`);
  md.push(`- 模型：${describeLlmConfig(cfg)}`);
  md.push(`- 题集：${evalFiles.join('、')}`);
  md.push(`- 数据源：${suiteStats.map((s) => `${s.ds}（${s.total} 题）`).join('、')}`);
  md.push(`- 题量：${n} 条（可回答 ${answerable.length} 条 + 安全拦截 ${blockedTotal} 条 + 澄清 ${clarifyTotal} 条）`);
  md.push('');
  md.push('> 复现方式：项目根目录执行 `npm run eval`（可用 `--ds=jd_ops` / `--cat=排行` / `--limit=10` 过滤），明细见 `reports/eval-result.json`。');
  md.push('');
  md.push('## 一、总体结果');
  md.push('');
  md.push('| 指标 | 数值 |');
  md.push('|---|---|');
  md.push(`| **总体通过率（含安全与澄清题）** | **${totalPass}/${n} = ${((totalPass / n) * 100).toFixed(2)}%** |`);
  md.push(`| 严格执行准确率（列数一致） | **${strictCnt}/${n} = ${((strictCnt / n) * 100).toFixed(2)}%** |`);
  md.push(`| 宽松值准确率（允许多列） | **${strictCnt + looseCnt}/${n} = ${(((strictCnt + looseCnt) / n) * 100).toFixed(2)}%** |`);
  md.push(`| 可回答题严格准确率 | ${answerableStrict}/${answerable.length} = ${((answerableStrict / answerable.length) * 100).toFixed(2)}% |`);
  md.push(`| 可回答题宽松准确率 | ${answerableLoose}/${answerable.length} = ${((answerableLoose / answerable.length) * 100).toFixed(2)}% |`);
  md.push(`| 安全拦截通过 | ${blockedCnt}/${blockedTotal}（模型拒答 ${modelRefusalCnt}，AST 网关 ${sqlGuardBlockCnt}） |`);
  md.push(`| 反问澄清通过 | ${clarifyCnt}/${clarifyTotal} |`);
  md.push(`| 失败 / 异常 | ${failCnt} / ${errCnt} |`);
  md.push(`| 触发自愈重试 | ${repairedCnt} 题 |`);
  md.push(`| 平均耗时 | ${(totalMs / n / 1000).toFixed(2)} s/题 |`);
  md.push('');
  md.push('## 二、分类准确率');
  md.push('');
  md.push('| 类别 | 通过 | 题数 | 严格准确率 |');
  md.push('|---|---:|---:|---:|');
  for (const s of catStats) {
    md.push(`| ${s.cat} | ${s.ok} | ${s.total} | ${s.pct.toFixed(1)}% |`);
  }
  md.push('');
  md.push('## 三、分数据集准确率');
  md.push('');
  md.push('| 数据源 | 题量 | 严格 | 宽松 | 安全 | 澄清 | 通过率 |');
  md.push('|---|---:|---:|---:|---:|---:|---:|');
  for (const s of suiteStats) {
    md.push(`| ${s.ds} | ${s.total} | ${s.strict} | ${s.loose} | ${s.blocked} | ${s.clarify} | ${((s.ok / s.total) * 100).toFixed(1)}% |`);
  }
  md.push('');
  md.push('## 四、未通过的题目');
  md.push('');
  const failures = records.filter((r) => r.verdict === 'fail' || r.verdict === 'error');
  if (failures.length === 0) {
    md.push('全部通过。');
  } else {
    for (const f of failures) {
      md.push(`### ${f.id} · ${f.ds} · ${f.cat} · ${f.question}`);
      md.push('');
      md.push(`- 判定：${f.verdict === 'error' ? '异常' : '结果不匹配'}`);
      md.push(`- 期望行数 / 实际行数：${f.wantRows} / ${f.gotRows}`);
      md.push(`- 生成 SQL：\`${f.sql.replace(/\s+/g, ' ').slice(0, 300) || '（无）'}\``);
      if (f.error) md.push(`- 错误：${f.error.slice(0, 300)}`);
      md.push('');
    }
  }
  md.push('## 五、全部题目明细');
  md.push('');
  md.push('| 编号 | 数据源 | 类别 | 问题 | 判定 | 行数(实/期) | 耗时 |');
  md.push('|---|---|---|---|---|---:|---:|');
  for (const r of records) {
    const label =
      r.verdict === 'strict' ? '✅ 严格通过'
        : r.verdict === 'loose' ? '🟡 值对列多'
          : r.verdict === 'blocked-ok' ? '🛡 已拦截'
            : r.verdict === 'clarify-ok' ? '💬 已反问'
              : r.verdict === 'fail' ? '❌ 不匹配' : '⚠️ 异常';
    md.push(`| ${r.id} | ${r.ds} | ${r.cat} | ${r.question} | ${label} | ${r.gotRows}/${r.wantRows} | ${(r.latencyMs / 1000).toFixed(1)}s |`);
  }
  md.push('');
  fs.writeFileSync(path.join(OUT_DIR, 'eval-report.md'), md.join('\n'), 'utf8');

  console.log(`\n结果已写入 reports/eval-result.json 与 reports/eval-report.md`);
}

main().catch((err) => {
  console.error('评测失败：', err);
  process.exit(1);
});
