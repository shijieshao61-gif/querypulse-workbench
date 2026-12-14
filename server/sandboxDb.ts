import fs from 'fs';
import path from 'path';
import initSqlJs, { type Database } from 'sql.js';
import type { TableSchema } from '../src/types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SANDBOX_DB_PATH = path.join(DATA_DIR, 'sandbox_ecommerce.sqlite');

let sandboxDbInstance: Database | null = null;

export const SANDBOX_SCHEMA_METADATA: TableSchema[] = [
  {
    name: 'dim_users',
    comment: '注册用户维表，记录用户城市线级、获客渠道、会员等级与注册时间',
    columns: [
      { name: 'user_id', type: 'INTEGER', comment: '用户唯一ID', isPrimaryKey: true },
      { name: 'nickname', type: 'TEXT', comment: '用户昵称' },
      { name: 'city_tier', type: 'TEXT', comment: '城市线级：一线/新一线/二线/三线及以下' },
      { name: 'province', type: 'TEXT', comment: '所在省份' },
      { name: 'channel', type: 'TEXT', comment: '获客渠道：小红书/抖音/微信搜索/自然流量/老客推荐' },
      { name: 'member_level', type: 'TEXT', comment: '会员等级：普通/银卡/金卡/黑卡' },
      { name: 'registered_at', type: 'TEXT', comment: '注册日期 YYYY-MM-DD' },
    ],
  },
  {
    name: 'dim_products',
    comment: '商品SKU维表，包含一级类目、二级类目、品牌、售价与采购成本',
    columns: [
      { name: 'product_id', type: 'INTEGER', comment: '商品ID', isPrimaryKey: true },
      { name: 'sku_code', type: 'TEXT', comment: 'SKU编码' },
      { name: 'product_name', type: 'TEXT', comment: '商品名称' },
      { name: 'category', type: 'TEXT', comment: '一级类目：数码3C/美妆护肤/家居生活/运动户外/食品饮料' },
      { name: 'sub_category', type: 'TEXT', comment: '二级子类目' },
      { name: 'brand', type: 'TEXT', comment: '品牌名称' },
      { name: 'unit_price', type: 'REAL', comment: '标准销售单价（元）' },
      { name: 'cost_price', type: 'REAL', comment: '商品采购成本（元）' },
    ],
  },
  {
    name: 'fact_orders',
    comment: '订单主事实表，记录每笔订单的支付状态、实付金额、优惠与下单渠道',
    columns: [
      { name: 'order_id', type: 'INTEGER', comment: '订单ID', isPrimaryKey: true },
      { name: 'user_id', type: 'INTEGER', comment: '下单用户ID（关联 dim_users.user_id）' },
      { name: 'order_status', type: 'TEXT', comment: '订单状态：completed(已完成)/paid(已支付)/cancelled(已取消)/refunded(已退款)' },
      { name: 'pay_amount', type: 'REAL', comment: '订单实付金额（元）' },
      { name: 'discount_amount', type: 'REAL', comment: '订单优惠抵扣金额（元）' },
      { name: 'payment_method', type: 'TEXT', comment: '支付方式：微信支付/支付宝/银行卡' },
      { name: 'order_channel', type: 'TEXT', comment: '下单终端：微信小程序/iOS App/Android App/H5网页' },
      { name: 'created_at', type: 'TEXT', comment: '下单时间 YYYY-MM-DD HH:MM:SS' },
      { name: 'paid_at', type: 'TEXT', comment: '支付时间 YYYY-MM-DD HH:MM:SS（未支付为空）' },
    ],
  },
  {
    name: 'fact_order_items',
    comment: '订单商品明细表，记录订单内每个SKU的购买数量与折后成交小计',
    columns: [
      { name: 'item_id', type: 'INTEGER', comment: '明细ID', isPrimaryKey: true },
      { name: 'order_id', type: 'INTEGER', comment: '订单ID（关联 fact_orders.order_id）' },
      { name: 'product_id', type: 'INTEGER', comment: '商品ID（关联 dim_products.product_id）' },
      { name: 'quantity', type: 'INTEGER', comment: '购买件数' },
      { name: 'item_amount', type: 'REAL', comment: '明细实付小计金额（元）' },
    ],
  },
  {
    name: 'fact_refunds',
    comment: '售后退款事实表，记录退款金额、退款原因与退款完成时间',
    columns: [
      { name: 'refund_id', type: 'INTEGER', comment: '退款单ID', isPrimaryKey: true },
      { name: 'order_id', type: 'INTEGER', comment: '关联订单ID（关联 fact_orders.order_id）' },
      { name: 'refund_amount', type: 'REAL', comment: '实际退款金额（元）' },
      { name: 'refund_reason', type: 'TEXT', comment: '退款原因：尺码不合/质量问题/拍错重拍/物流过慢/其他' },
      { name: 'refund_status', type: 'TEXT', comment: '退款状态：approved(已退款)/processing(处理中)' },
      { name: 'refunded_at', type: 'TEXT', comment: '退款时间 YYYY-MM-DD HH:MM:SS' },
    ],
  },
  {
    name: 'sec_user_credentials',
    comment: '[敏感受控表] 用户敏感凭据与实名信息表（默认受安全策略保护禁止查询）',
    columns: [
      { name: 'user_id', type: 'INTEGER', comment: '用户ID', isPrimaryKey: true },
      { name: 'phone_number', type: 'TEXT', comment: '完整手机号' },
      { name: 'id_card_no', type: 'TEXT', comment: '身份证号' },
      { name: 'password_hash', type: 'TEXT', comment: '登录密码哈希' },
    ],
  },
];

function createSeededRng(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function seedSandboxDatabase(db: Database): void {
  db.exec(`
    CREATE TABLE dim_users (
      user_id INTEGER PRIMARY KEY,
      nickname TEXT NOT NULL,
      city_tier TEXT NOT NULL,
      province TEXT NOT NULL,
      channel TEXT NOT NULL,
      member_level TEXT NOT NULL,
      registered_at TEXT NOT NULL
    );

    CREATE TABLE dim_products (
      product_id INTEGER PRIMARY KEY,
      sku_code TEXT NOT NULL,
      product_name TEXT NOT NULL,
      category TEXT NOT NULL,
      sub_category TEXT NOT NULL,
      brand TEXT NOT NULL,
      unit_price REAL NOT NULL,
      cost_price REAL NOT NULL
    );

    CREATE TABLE fact_orders (
      order_id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      order_status TEXT NOT NULL,
      pay_amount REAL NOT NULL,
      discount_amount REAL NOT NULL,
      payment_method TEXT NOT NULL,
      order_channel TEXT NOT NULL,
      created_at TEXT NOT NULL,
      paid_at TEXT
    );

    CREATE TABLE fact_order_items (
      item_id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      item_amount REAL NOT NULL
    );

    CREATE TABLE fact_refunds (
      refund_id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL,
      refund_amount REAL NOT NULL,
      refund_reason TEXT NOT NULL,
      refund_status TEXT NOT NULL,
      refunded_at TEXT NOT NULL
    );

    CREATE TABLE sec_user_credentials (
      user_id INTEGER PRIMARY KEY,
      phone_number TEXT NOT NULL,
      id_card_no TEXT NOT NULL,
      password_hash TEXT NOT NULL
    );
  `);

  const rng = createSeededRng(20261209);
  const pick = <T,>(arr: T[]): T => arr[Math.floor(rng() * arr.length)];

  const cityTiers = ['一线', '一线', '新一线', '新一线', '新一线', '二线', '二线', '三线及以下'];
  const provinces = ['广东', '浙江', '江苏', '上海', '北京', '四川', '湖北', '福建', '山东', '河南'];
  const channels = ['小红书', '抖音', '微信搜索', '自然流量', '老客推荐'];
  const memberLevels = ['普通', '普通', '普通', '银卡', '银卡', '金卡', '黑卡'];

  // 1. Seed 320 users registered between 2026-01 and 2026-11
  const insertUser = db.prepare(
    'INSERT INTO dim_users (user_id, nickname, city_tier, province, channel, member_level, registered_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insertCred = db.prepare(
    'INSERT INTO sec_user_credentials (user_id, phone_number, id_card_no, password_hash) VALUES (?, ?, ?, ?)'
  );
  for (let u = 1; u <= 320; u++) {
    const regMonth = 1 + Math.floor(rng() * 11); // 1..11
    const regDay = 1 + Math.floor(rng() * 28);
    const registeredAt = `2026-${pad2(regMonth)}-${pad2(regDay)}`;
    insertUser.run([
      u,
      `会员_${String(u).padStart(4, '0')}`,
      pick(cityTiers),
      pick(provinces),
      pick(channels),
      pick(memberLevels),
      registeredAt,
    ]);
    insertCred.run([
      u,
      `138${String(10000000 + u * 7919).slice(0, 8)}`,
      `31010119920101${String(1000 + u)}`,
      `scrypt$masked_hash_${u}`,
    ]);
  }
  insertUser.free();
  insertCred.free();

  // 2. Seed 30 realistic products across 5 categories
  const catalog: Array<[string, string, string, string, number, number]> = [
    ['降噪无线蓝牙耳机 Pro', '数码3C', '音频设备', '声阔SoundCore', 699, 340],
    ['磁吸无线快充移动电源', '数码3C', '充电配件', '安克Anker', 229, 105],
    ['机械矮轴无线键盘 75%', '数码3C', '外设键鼠', 'Keychron', 549, 270],
    ['4K Type-C 桌面扩展坞', '数码3C', '电脑配件', '绿联UGREEN', 299, 130],
    ['便携式智能投影仪 Mini', '数码3C', '智能影音', '极米XGIMI', 1899, 1120],
    ['桌面双模蓝牙音响', '数码3C', '音频设备', '漫步者', 399, 190],
    ['玻色因抗初老精华液 50ml', '美妆护肤', '面部精华', '珀莱雅', 329, 98],
    ['氨基酸温和洁面慕斯', '美妆护肤', '洁面卸妆', '薇诺娜', 138, 42],
    ['高倍清透防晒乳 SPF50+', '美妆护肤', '防晒隔离', '蜜丝婷', 119, 36],
    ['修护神经酰胺保湿面霜', '美妆护肤', '面霜乳液', '适乐肤', 168, 55],
    ['早C晚A焕亮眼霜套装', '美妆护肤', '眼部护理', '丸美', 279, 85],
    ['丝绒雾面持色唇釉', '美妆护肤', '彩妆唇部', '橘朵', 69, 21],
    ['全自动意式家用咖啡机', '家居生活', '厨房电器', '柏翠', 1299, 710],
    ['人体工学护腰办公椅', '家居生活', '办公家具', '黑白调', 899, 460],
    ['智能恒温烧水壶 1.5L', '家居生活', '生活小电', '米家', 179, 88],
    ['60支新疆长绒棉四件套', '家居生活', '床上用品', '水星家纺', 459, 195],
    ['无火香薰雪松礼盒', '家居生活', '家居香氛', '观夏', 258, 76],
    ['无线手持除螨吸尘器', '家居生活', '清洁电器', '追觅', 649, 350],
    ['碳板缓震马拉松跑鞋', '运动户外', '跑步装备', '必迈', 529, 235],
    ['防泼水轻量冲锋衣', '运动户外', '户外服饰', '伯希和', 499, 210],
    ['加厚防滑天然橡胶瑜伽垫', '运动户外', '健身器材', 'Keep', 159, 62],
    ['铝合金折叠露营蛋卷桌', '运动户外', '露营装备', '挪客', 289, 128],
    ['运动智能心率手环', '运动户外', '智能穿戴', '华为', 249, 138],
    ['316不锈钢户外保温杯 1L', '运动户外', '水具水壶', '哈尔斯', 119, 44],
    ['云南高山精品挂耳咖啡 30包', '食品饮料', '冲调饮品', '三顿半', 168, 72],
    ['每日坚果混合果仁礼盒', '食品饮料', '健康零食', '沃隆', 129, 58],
    ['零糖乌龙茶整箱 15瓶装', '食品饮料', '即饮茶饮', '东方树叶', 68, 34],
    ['有机纯牛奶 250ml*24盒', '食品饮料', '乳品烘焙', '金典', 98, 52],
    ['低脂高蛋白鸡胸肉肠', '食品饮料', '轻食代餐', '鲨鱼菲特', 79, 33],
    ['陈皮普洱养生茶礼盒', '食品饮料', '传统茗茶', '小罐茶', 360, 145],
  ];

  const insertProd = db.prepare(
    'INSERT INTO dim_products (product_id, sku_code, product_name, category, sub_category, brand, unit_price, cost_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  catalog.forEach((item, idx) => {
    const pid = idx + 1;
    insertProd.run([
      pid,
      `SKU-${String(pid).padStart(4, '0')}`,
      item[0],
      item[1],
      item[2],
      item[3],
      item[4],
      item[5],
    ]);
  });
  insertProd.free();

  // 3. Seed 1,680 orders spanning 2026-07-01 to 2026-12-09
  // Bias repeat purchases for certain users so repurchase rate queries have rich realistic cohorts!
  const months = [
    { year: 2026, month: 7, days: 31, volume: 230 },
    { year: 2026, month: 8, days: 31, volume: 255 },
    { year: 2026, month: 9, days: 30, volume: 280 },
    { year: 2026, month: 10, days: 31, volume: 310 },
    { year: 2026, month: 11, days: 30, volume: 425 }, // 双11峰值!
    { year: 2026, month: 12, days: 9, volume: 180 },  // 12月前9天
  ];

  const paymentMethods = ['微信支付', '微信支付', '支付宝', '支付宝', '银行卡'];
  const orderChannels = ['微信小程序', '微信小程序', 'iOS App', 'Android App', 'H5网页'];
  const refundReasons = ['尺码不合', '质量问题', '拍错重拍', '物流过慢', '其他'];

  const insertOrder = db.prepare(
    'INSERT INTO fact_orders (order_id, user_id, order_status, pay_amount, discount_amount, payment_method, order_channel, created_at, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insertItem = db.prepare(
    'INSERT INTO fact_order_items (item_id, order_id, product_id, quantity, item_amount) VALUES (?, ?, ?, ?, ?)'
  );
  const insertRefund = db.prepare(
    'INSERT INTO fact_refunds (refund_id, order_id, refund_amount, refund_reason, refund_status, refunded_at) VALUES (?, ?, ?, ?, ?, ?)'
  );

  let orderId = 10001;
  let itemId = 50001;
  let refundId = 9001;

  for (const m of months) {
    for (let i = 0; i < m.volume; i++) {
      // Loyal core users (1..140) purchase more frequently -> creates realistic ~35-45% repurchase cohorts
      const isLoyalPool = rng() < 0.62;
      const userId = isLoyalPool
        ? 1 + Math.floor(rng() * 140)
        : 141 + Math.floor(rng() * 180);

      const day = 1 + Math.floor(rng() * m.days);
      const hour = 8 + Math.floor(rng() * 15);
      const min = Math.floor(rng() * 60);
      const sec = Math.floor(rng() * 60);
      const createdAt = `${m.year}-${pad2(m.month)}-${pad2(day)} ${pad2(hour)}:${pad2(min)}:${pad2(sec)}`;

      const statusRoll = rng();
      let orderStatus = 'completed';
      if (statusRoll < 0.08) orderStatus = 'cancelled';
      else if (statusRoll < 0.16) orderStatus = 'refunded';
      else if (m.month === 12 && statusRoll < 0.35) orderStatus = 'paid';

      const paidAt =
        orderStatus === 'cancelled'
          ? null
          : `${m.year}-${pad2(m.month)}-${pad2(day)} ${pad2(hour)}:${pad2(Math.min(59, min + 2))}:${pad2(sec)}`;

      // Pick 1..3 items per order
      const itemCount = rng() < 0.68 ? 1 : rng() < 0.9 ? 2 : 3;
      let rawTotal = 0;
      const orderItemsTemp: Array<{ productId: number; qty: number; lineTotal: number }> = [];

      for (let k = 0; k < itemCount; k++) {
        // Slightly favor 美妆护肤 & 食品饮料 for repeat orders, 数码3C in Nov
        let prodIdx = Math.floor(rng() * catalog.length);
        if (m.month === 11 && rng() < 0.35) {
          prodIdx = Math.floor(rng() * 6); // 数码3C promo
        }
        const prod = catalog[prodIdx];
        const qty = prod[4] > 400 ? 1 : rng() < 0.78 ? 1 : 2;
        const lineDiscount = m.month === 11 ? 0.88 : 0.95;
        const lineTotal = Math.round(prod[4] * qty * lineDiscount * 100) / 100;
        rawTotal += lineTotal;
        orderItemsTemp.push({
          productId: prodIdx + 1,
          qty,
          lineTotal,
        });
      }

      const discountAmount =
        m.month === 11
          ? Math.round(rawTotal * 0.12 * 100) / 100
          : Math.round(rawTotal * (rng() < 0.4 ? 0.06 : 0.02) * 100) / 100;
      const payAmount = Math.max(10, Math.round((rawTotal - discountAmount) * 100) / 100);

      insertOrder.run([
        orderId,
        userId,
        orderStatus,
        payAmount,
        discountAmount,
        pick(paymentMethods),
        pick(orderChannels),
        createdAt,
        paidAt,
      ]);

      for (const it of orderItemsTemp) {
        // Proportionally adjust item_amount so SUM(item_amount) stays aligned with payAmount
        const ratio = rawTotal > 0 ? payAmount / rawTotal : 1;
        const adjustedItemAmount = Math.round(it.lineTotal * ratio * 100) / 100;
        insertItem.run([itemId++, orderId, it.productId, it.qty, adjustedItemAmount]);
      }

      if (orderStatus === 'refunded') {
        const refundDay = Math.min(m.days, day + Math.floor(rng() * 3));
        const refundedAt = `${m.year}-${pad2(m.month)}-${pad2(refundDay)} ${pad2(Math.min(23, hour + 1))}:${pad2(min)}:00`;
        const isPartial = rng() < 0.2;
        const refundAmount = isPartial ? Math.round(payAmount * 0.5 * 100) / 100 : payAmount;
        insertRefund.run([
          refundId++,
          orderId,
          refundAmount,
          pick(refundReasons),
          rng() < 0.9 ? 'approved' : 'processing',
          refundedAt,
        ]);
      }

      orderId++;
    }
  }

  insertOrder.free();
  insertItem.free();
  insertRefund.free();
}

export async function getSandboxDb(): Promise<Database> {
  if (sandboxDbInstance) return sandboxDbInstance;

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  const SQL = await initSqlJs();

  if (fs.existsSync(SANDBOX_DB_PATH)) {
    const fileBuffer = fs.readFileSync(SANDBOX_DB_PATH);
    sandboxDbInstance = new SQL.Database(fileBuffer);
  } else {
    sandboxDbInstance = new SQL.Database();
    seedSandboxDatabase(sandboxDbInstance);
    const exported = sandboxDbInstance.export();
    fs.writeFileSync(SANDBOX_DB_PATH, Buffer.from(exported));
  }

  return sandboxDbInstance;
}

export async function getSandboxSchemaWithCounts(): Promise<TableSchema[]> {
  const db = await getSandboxDb();
  return SANDBOX_SCHEMA_METADATA.map((table) => {
    try {
      const res = db.exec(`SELECT COUNT(*) AS cnt FROM ${table.name}`);
      const cnt = Number(res[0]?.values?.[0]?.[0] ?? 0);
      return { ...table, rowCount: cnt };
    } catch {
      return table;
    }
  });
}
