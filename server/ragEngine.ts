import type {
  GlossaryTerm,
  RetrievalTrace,
  SqlExample,
  TableSchema,
} from '../src/types.ts';

const SYNONYM_GROUPS: string[][] = [
  ['gmv', '成交额', '销售额', '流水', '营收', '成交总额', '金额', 'pay_amount'],
  ['净成交', '净销售', '净收入', '扣退款', 'net'],
  ['复购', '回头客', '二次购买', '多次购买', '留存'],
  ['客单价', 'aov', '平均订单', '笔单价', '单均'],
  ['毛利', '利润', '毛利率', '成本', 'cost_price'],
  ['退款', '退货', '售后', 'refund'],
  ['类目', '品类', '分类', 'category'],
  ['渠道', '来源', '获客', '终端', 'channel'],
  ['会员', 'vip', '金卡', '黑卡', '银卡', '用户', 'member_level'],
  ['城市', '线级', '省份', '地区', 'city_tier', 'province'],
  ['月', '趋势', '每月', '环比', '时间', 'month'],
  ['商品', 'sku', '爆款', '热销', '产品', 'product'],
];

function extractTokens(text: string): Set<string> {
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, ' ').trim();
  const tokens = new Set<string>();

  for (const part of normalized.split(/\s+/)) {
    if (!part) continue;
    tokens.add(part);
    // Add Chinese 2-char bigrams for better fuzzy matching without spaces
    if (/[\u4e00-\u9fa5]/.test(part) && part.length >= 2) {
      for (let i = 0; i < part.length - 1; i++) {
        tokens.add(part.slice(i, i + 2));
      }
    }
  }

  // Expand synonyms
  for (const group of SYNONYM_GROUPS) {
    const matched = group.some((kw) => normalized.includes(kw));
    if (matched) {
      for (const kw of group) {
        tokens.add(kw);
      }
    }
  }

  return tokens;
}

function scoreOverlap(queryTokens: Set<string>, targetText: string): number {
  const targetTokens = extractTokens(targetText);
  let score = 0;
  for (const qt of queryTokens) {
    if (targetTokens.has(qt)) {
      score += qt.length >= 3 ? 2 : 1;
    }
  }
  return score;
}

export interface CalibrationContext {
  allowedTables: TableSchema[];
  blockedTables: string[];
  matchedGlossary: GlossaryTerm[];
  matchedExamples: SqlExample[];
  trace: RetrievalTrace;
}

export function retrieveCalibrationContext(
  question: string,
  allTables: TableSchema[],
  blockedTables: string[],
  glossary: GlossaryTerm[],
  examples: SqlExample[]
): CalibrationContext {
  const blockedSet = new Set(blockedTables.map((t) => t.toLowerCase()));
  const allowedTables = allTables.filter((t) => !blockedSet.has(t.name.toLowerCase()));
  const queryTokens = extractTokens(question);

  // Score tables
  const scoredTables = allowedTables.map((t) => {
    const tableCorpus = [
      t.name,
      t.comment ?? '',
      ...t.columns.map((c) => `${c.name} ${c.comment ?? ''}`),
    ].join(' ');
    const score = scoreOverlap(queryTokens, tableCorpus);
    return {
      table: t,
      score,
      reason:
        score > 0
          ? `字段/注释与提问关键词匹配 (得分 ${score})`
          : '基础 Schema 上下文保留',
    };
  });

  scoredTables.sort((a, b) => b.score - a.score);

  // For lightweight schemas (<= 10 tables), pass all allowed tables so multi-table JOINs never miss bridge tables;
  // for larger schemas, pass top 8 highest scoring tables.
  const selectedTables =
    scoredTables.length <= 10
      ? scoredTables.map((s) => s.table)
      : scoredTables.slice(0, 8).map((s) => s.table);

  // Score glossary terms
  const scoredGlossary = glossary
    .map((g) => {
      const corpus = `${g.term} ${g.aliases.join(' ')} ${g.definition}`;
      let score = scoreOverlap(queryTokens, corpus);
      const qLower = question.toLowerCase();
      if (
        qLower.includes(g.term.toLowerCase()) ||
        g.aliases.some((a) => qLower.includes(a.toLowerCase()))
      ) {
        score += 5;
      }
      return { item: g, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  // Score SQL examples
  const scoredExamples = examples
    .map((ex) => {
      const corpus = `${ex.question} ${ex.notes ?? ''} ${ex.tablesUsed.join(' ')}`;
      const score = scoreOverlap(queryTokens, corpus);
      return { item: ex, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  return {
    allowedTables: selectedTables,
    blockedTables,
    matchedGlossary: scoredGlossary.map((s) => s.item),
    matchedExamples: scoredExamples.map((s) => s.item),
    trace: {
      matchedTables: scoredTables.slice(0, 6).map((s) => ({
        name: s.table.name,
        comment: s.table.comment,
        score: s.score,
        reason: s.reason,
      })),
      recalledTerms: scoredGlossary.map((s) => ({
        id: s.item.id,
        term: s.item.term,
        sqlFormula: s.item.sqlFormula,
        score: s.score,
      })),
      recalledExamples: scoredExamples.map((s) => ({
        id: s.item.id,
        question: s.item.question,
        sql: s.item.sql,
        score: s.score,
      })),
    },
  };
}
