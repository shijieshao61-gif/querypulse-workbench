/**
 * 把 project1-ecom-analysis 的业务口径导入 QueryPulse 的「术语与示例校准」，
 * 用于评测 ecom_ops 真实库。可重复执行（同名术语会被更新）。
 *
 * 用法：先启动服务（npm run dev 或 node server.ts），再执行
 *   node scripts/seed-ecom-ops.mjs
 */
const API = process.env.QP_API ?? 'http://127.0.0.1:3000';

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

const list = await api('GET', '/api/datasources');
const ds = list.dataSources.find((d) => d.databaseName === 'ecom_ops');
if (!ds) throw new Error('未找到 ecom_ops 数据源，请先在页面或 API 中接入');

const terms = [
  { term: 'GMV', aliases: ['成交额', '销售额', '卖了多少', '营收', '成交金额'], definition: '已支付订单的实付金额合计（订单实付金额 > 0），退货单独统计、不退减 GMV。', sqlFormula: 'SUM(o.pay_amount) FROM fact_order o WHERE o.pay_amount > 0' },
  { term: '订单量', aliases: ['订单数', '单量', '订单量'], definition: '已支付订单的笔数（订单实付金额 > 0）。', sqlFormula: 'COUNT(*) FROM fact_order o WHERE o.pay_amount > 0' },
  { term: '客单价', aliases: ['AOV', '平均订单金额', '笔单价'], definition: 'GMV 除以订单量，必须用 SUM(实付金额)/COUNT(订单) 重算，不能用 AVG。', sqlFormula: 'ROUND(SUM(o.pay_amount) / NULLIF(COUNT(DISTINCT o.order_id), 0), 2)' },
  { term: '访客数', aliases: ['UV', '访客', '流量'], definition: '店铺访客人数，来自流量表，按日×店铺汇总。', sqlFormula: 'SUM(fact_traffic.visitor)' },
  { term: '成交人数', aliases: ['买家数', '成交用户'], definition: '有已支付订单的去重买家数。', sqlFormula: 'COUNT(DISTINCT o.buyer_id) FROM fact_order o WHERE o.pay_amount > 0' },
  { term: '成交转化率', aliases: ['转化率', 'CVR'], definition: '成交人数 / 访客数 × 100，必须用汇总成交人数与汇总访客数相除。', sqlFormula: 'ROUND(COUNT(DISTINCT o.buyer_id) / NULLIF(SUM(t.visitor), 0) * 100, 2)' },
  { term: '退款金额', aliases: ['退货金额', '退款总额', '退款额'], definition: '退货单（fact_return）的退款金额合计。', sqlFormula: 'SUM(fact_return.refund_amount)' },
  { term: '退款订单数', aliases: ['退款订单', '退货订单数', '退款单量'], definition: '发生退款的订单数量，按退货单的订单号去重。', sqlFormula: 'COUNT(DISTINCT fact_return.order_id)' },
  { term: '加购人数', aliases: ['加购', '购物车人数', '加购数'], definition: '加购人数（不是加购件数），来自流量表。', sqlFormula: 'SUM(fact_traffic.add_cart)' },
  { term: '曝光量', aliases: ['曝光', '展现'], definition: '商品曝光次数，来自流量表。', sqlFormula: 'SUM(fact_traffic.impression)' },
  { term: '点击量', aliases: ['点击', '点击次数', '浏览量'], definition: '曝光后的点击次数，来自流量表。', sqlFormula: 'SUM(fact_traffic.click)' },
  { term: '品类', aliases: ['二级品类', '类目', '类别'], definition: '商品类目 dim_product.category（本库只有一级类目，没有单独的二级品类字段）。', sqlFormula: 'dim_product.category' },
  { term: '大促', aliases: ['大促期', '促销期'], definition: '促销期订单，可用 dim_date.is_promo = 1 或 dim_date.promo_name 标识（618/双11/双12/年货节/38节）。', sqlFormula: 'dim_date.is_promo = 1' },
  { term: '预售', aliases: ['预售期', '双11预售'], definition: '预售活动：dim_activity.is_presale = 1 的大促活动，订单通过 fact_order.activity_id 关联。', sqlFormula: 'dim_activity.is_presale = 1' },
  { term: '时间口径：最新一天', aliases: ['最新日期', '昨天', '今天', '最新数据', '最近一天'], definition: '以 dim_date 中的最大日期为数据最新一天；数据有延迟时，相对时间以它为基准。', sqlFormula: 'dim_date.full_date = (SELECT MAX(full_date) FROM dim_date)' },
  { term: '时间口径：上周', aliases: ['上周', '上一周'], definition: '数据最新日期之前的 7 个完整自然日（不含最新日期当天）。', sqlFormula: 'dim_date.full_date >= DATE_SUB((SELECT MAX(full_date) FROM dim_date), INTERVAL 7 DAY) AND dim_date.full_date < (SELECT MAX(full_date) FROM dim_date)' },
  { term: '时间口径：最近 N 天', aliases: ['最近15天', '最近 N 天', '近N天', '最近N天'], definition: '以数据最新日期为最后一天，向前取 N 天（共 N 天，包含最新日期）。', sqlFormula: 'dim_date.full_date > DATE_SUB((SELECT MAX(full_date) FROM dim_date), INTERVAL N DAY)' },
  { term: '时间口径：近半年', aliases: ['近半年', '最近半年', '最近6个月', '近6个月'], definition: '以数据最新日期所在月为最后一个月，向前取 6 个完整自然月。', sqlFormula: "dim_date.full_date >= DATE_FORMAT(DATE_SUB((SELECT MAX(full_date) FROM dim_date), INTERVAL 5 MONTH), '%Y-%m-01')" },
  { term: '时间口径：今年', aliases: ['今年', '本年', '今年累计'], definition: '以数据最新日期所在年份为今年。', sqlFormula: 'dim_date.year = YEAR((SELECT MAX(full_date) FROM dim_date))' },
];

const existing = (
  await api('GET', `/api/glossary?dataSourceId=${encodeURIComponent(ds.id)}&includeDrafts=1`)
).terms;
const byName = new Map(existing.map((t) => [t.term, t]));

let saved = 0;
for (const t of terms) {
  const hit = byName.get(t.term);
  await api('POST', '/api/glossary', { ...t, dataSourceId: ds.id, status: 'active', ...(hit ? { id: hit.id } : {}) });
  saved++;
}
console.log(`ecom_ops 术语：已写入并发布 ${saved} 条（数据源 id=${ds.id}）`);
