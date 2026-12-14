# QueryPulse 智数工作台

面向业务与运营人员的轻量级智能问数（Text-to-SQL / ChatBI）工作台。项目不只关注“把自然语言变成 SQL”，更关注业务人员**敢不敢信、口径是否一致、生产库是否安全、错误能否被发现和修正**。

> 产品复盘、简历写法与面试讲述提纲见 [PRODUCT_CASE.md](./PRODUCT_CASE.md)。

## 1. 解决的业务问题

业务人员想做一次数据分析，通常要经历“提需求 → 等排期 → 反复确认口径 → 拿结果”的长链路；直接使用通用 AI 问数又面临四类顾虑：

1. **口径不一致**：GMV 是否排除取消、退款，复购率的分母是谁，不同人理解不同。
2. **过程不可信**：只给一个数字或 SQL，业务人员无法确认用了哪些表、哪些口径。
3. **安全不可控**：自然语言可能诱导模型生成写操作，或访问敏感表。
4. **失败不可恢复**：字段写错、方言不兼容或年份猜错后，用户只能重新提问。

QueryPulse 围绕这四个问题，构建了“校准 → 生成 → 校验 → 执行 → 解释 → 沉淀”的完整闭环。

## 2. 核心能力

### 2.1 可信问数链路

- **业务术语与标准 SQL 示例召回**：提问时按关键词、别名、表结构注释召回相关指标口径与 Few-Shot 示例。
- **多模型适配**：支持 DeepSeek、通义千问、智谱 GLM、Kimi、Ollama 等 OpenAI 兼容服务，也支持 Google Gemini。
- **方言适配**：内置 SQLite 电商沙箱，并支持 MySQL / PostgreSQL 外部数据源。
- **自动纠错**：SQL 语法错误、字段错误或执行报错会携带真实错误信息让模型重写，最多尝试 3 轮。
- **空结果兜底**：执行成功但结果为空或全 NULL 时，探测授权表的真实时间范围，再判断是相对时间推算出错，还是用户指定时间段确实无数据。
- **业务结论与可视化**：输出 KPI、折线、柱状、饼图、表格和简明业务摘要，支持 CSV 导出。

### 2.2 口径治理闭环

校准知识库不是简单的“收藏夹”，而是带审核状态的治理流程：

`AI 推荐 / 问数收藏 → 待审核草稿 → 人工核对 → 发布 → 参与后续问数`

- 草稿和已撤回内容**不会参与**问数检索。
- 从问数结果收藏示例时先进入待审核，并提示确认结果口径。
- AI 从表结构生成的口径和 SQL 推荐只进入待审核区。
- 发布 SQL 示例前会执行只读 AST 校验，写操作、多语句和受控表会被拒绝。
- 支持对术语和示例进行编辑、撤回、重新发布与删除确认。

### 2.3 分层安全与透明追踪

- **模型层**：提示词约束只读查询与敏感请求拒答。
- **规则层**：关键词预检拦截写操作、DDL、延时函数、锁操作等。
- **AST 层**：只允许单条只读 `SELECT`（含 `WITH` CTE），拦截多语句、系统元数据表和受控敏感表。
- **执行层**：PostgreSQL / MySQL 使用只读事务和查询超时；结果最多返回 500 行。
- **可观测层**：展示命中的术语、示例、Schema 排序、每轮 SQL、错误信息与耗时。
- **明确归因**：页面区分“模型安全拒答”和“AST 安全网关拦截”，避免把模型拒答误报成规则拦截。

### 2.4 数据源与表结构管理

- 内置电商零售沙箱：320 名用户、30 个 SKU、1,680+ 订单、明细、退款及敏感受控表演示表。
- 支持 MySQL / PostgreSQL 连接测试、Schema 自动探测、表样本预览和受控表配置。
- 外部数据源的快捷问题会优先选择事实表，而不是默认第一张维表。

## 3. 验证结果

### 3.1 80 题跨库自动评测（沙箱 30 + 京东库 40 + 多平台库 10）

`reports/eval-report.md` 记录了一次跨三个数据源的 80 题自动评测（DeepSeek-chat，2026-12-15）：

| 数据集 | 题量 | 严格通过 | 安全拦截 | 通过率 |
|---|---:|---:|---:|---:|
| 内置 SQLite 电商沙箱 `sandbox-ecommerce` | 30 | 27 | 3 | 30/30 |
| 真实 MySQL 京东店铺经营库 `jd_ops`（3 年、33,846 行、5 张表） | 40 | 40 | — | 40/40 |
| 真实 MySQL 多平台电商库 `ecom_ops`（18 个月、184,016 单、12 张表） | 10 | 10 | — | 10/10 |
| **合计** | **80** | **77** | **3** | **80/80** |

- 可回答题严格准确率 77/77 = 100%；宽松准确率 77/77 = 100%
- 平均耗时 2.14 秒/题，触发自愈重试 0 题
- 真实库侧接入了两个数据源的业务语义层：
  - `jd_ops`：原 `project2-text2sql` 的 11 个指标 + 7 条时间口径 + 5 条补充/修正（达成率需先按月聚合、时间口径以数据最新日期为准）与 14 条标准 SQL 示例；
  - `ecom_ops`：19 条术语（GMV、订单量、客单价、访客数、成交转化率、退款金额、退款订单数、加购人数、曝光、点击、大促、预售、品类、时间口径等），由 `scripts/seed-ecom-ops.mjs` 导入并发布为生效。
- 安全 3/3 仍表现为模型主动拒答（AST 网关拦截 0）；AST 网关与自愈计数逻辑由 `npm test` 覆盖，但端到端自愈重试尚未被本次 80 题评测触发

**迭代过程（2026-12-15）**：新增 20 题实测暴露并修复了四类问题——
1. 题目字段与数据源不匹配（退款 / 预售 / 加购只在 `ecom_ops`，目标 / 达成率只在 `jd_ops`）→ 按数据源拆分题集；
2. MySQL 查询超时保护失效（一条笛卡尔积 SQL 卡了约 7 分 42 秒）→ 设置 `SESSION max_execution_time = 10s`，超时后销毁连接；
3. 事实表与目标表直接 JOIN 导致目标值被按日明细重复累加（季度达成率被算成 0.1%）→ 新增规则「先聚合到年+月再连目标表」并补充正确口径；
4. 对比类查询输出形状、无目标表时不得用占比冒充达成率 → 细化提示词规则。
修复后复测 80/80，新增 20 题全部严格通过。

**解读边界**：`jd_ops` 的 30 道题沿用作者此前项目的题集与标准 SQL，`ecom_ops` 与新增题集由作者编写，同一人出题、同一人调提示词，存在过拟合风险；80 题样本仍偏小、题型偏规整，不能当作任意企业库上的生产准确率。

**复现**：本地启动 MySQL（库 `jd_ops` 和 `ecom_ops`）→ 启动服务 → `node scripts/seed-jdops.mjs <project2-text2sql 目录>`、`node scripts/seed-ecom-ops.mjs` → `npm run eval`。

### 3.2 确定性自动化测试

```bash
npm test
```

当前包含 17 项不依赖大模型的确定性用例，覆盖：

- 单条 `SELECT`、`WITH CTE` 放行；
- 写操作、多语句注入、受控表、系统表、MySQL `SLEEP` 拦截；
- 业务术语、标准示例与敏感表隔离召回；
- 只有 SQL 实际变化且最终成功才计为“有效自愈”；
- 空结果、全 NULL、数值 0 的区分，以及空结果原因说明。

### 3.3 已完成的体验修复

- 修复无数据时“重复生成相同 SQL 却显示自愈成功”的误导。
- 无数据结果优先展示数据覆盖范围或无数据原因，不再用笼统猜测代替。
- 敏感请求被拒后不再错误引导用户去“补充业务术语”。
- 加载阶段文案去掉硬编码的 Gemini，并明确为阶段示意。
- 删除数据源、术语、SQL 示例前增加确认，避免误删级联数据。
- MySQL 慢查询在 10 秒内由服务端强制中断（`SESSION max_execution_time`），不再出现数分钟无响应。
- 模型服务网络抖动 / 429 / 5xx 自动重试最多 3 次（401/402 等需要用户处理的不重试）。
- 多事实表、事实表与目标表 JOIN 前必须先聚合到同一粒度，避免指标被按行数成倍放大。
- 授权库缺少目标表时明确拒答，不再用占比 / 排名等指标冒充「达成率」。
- 数据有延迟时，相对时间（上周 / 最近 N 天 / 近半年等）统一以数据最新日期为基准。

## 4. 快速运行

### 4.1 环境要求

- Node.js 20.x 或 22.x+（当前也在 Node 24 下验证过）
- DeepSeek / 通义 / GLM / Kimi / Ollama 等 OpenAI 兼容 API Key，或 Gemini API Key

### 4.2 Windows 一键启动

```powershell
.\start-local.ps1
```

或手动执行：

```powershell
npm install
Copy-Item .env.example .env
# 编辑 .env，填写 LLM_API_KEY 等配置
npm run dev
```

打开 `http://localhost:3000`。首次启动会自动生成内置沙箱与本地元数据存储。

### 4.3 常用命令

```bash
npm run dev       # 本地开发，Vite 中间件 + Express
npm run lint      # TypeScript 类型检查
npm test          # 17 项确定性自动化测试（不调用大模型）
npm run verify    # lint + test
npm run build     # 构建前端静态产物到 dist/
npm start         # 以 production 模式启动（跨平台入口）
npm run eval                # 跑全部 80 题（沙箱 30 + jd_ops 40 + ecom_ops 10）并写入 reports/
npm run eval -- --ds=jd_ops # 只跑某个数据源
npm run eval -- --cat=排行   # 只跑某一类
npm run eval -- --limit=10  # 只跑前 10 题
npm run eval -- --file=questions.ecom_ops.jsonl  # 只跑某个题集文件
```

## 5. 模型配置

`.env.example` 提供完整模板，以下以 DeepSeek 为例：

```env
LLM_PROVIDER="openai"
LLM_BASE_URL="https://api.deepseek.com/v1"
LLM_API_KEY="sk-你的Key"
LLM_MODEL="deepseek-chat"

PORT=3000
APP_URL="http://localhost:3000"
```

其他兼容服务示例：

| 服务 | `LLM_BASE_URL` | `LLM_MODEL` |
|---|---|---|
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-flash` |
| Kimi | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |
| 本地 Ollama | `http://127.0.0.1:11434/v1` | `qwen2.5:7b` |

修改 `.env` 后需重启服务。

## 6. 接入外部 MySQL / PostgreSQL

1. 在数据库中创建仅具备 `SELECT` 权限的只读账号。
2. 打开页面右上角「接入外部数据库」，或进入「数据源与表结构」。
3. 填写连接信息，点击「测试连接并探测表」。
4. 保存后可按需把敏感表设为「受控禁用」。
5. 建议先在「术语与示例校准」中生成推荐口径，人工核对并发布后再正式提问。

生产环境仍建议结合数据库侧权限、网络白名单、字段级脱敏与审计系统使用，不要仅依赖应用层 AST 校验。

## 7. 项目结构

```text
src/                     React 前端工作台
  App.tsx                问数主页、结果展示与导航
  components/            校准库、数据源管理、图表、追踪面板
server.ts                Express API 与 Vite/静态资源挂载
server/
  geminiSqlAgent.ts      Text-to-SQL 主流水线
  querySignals.ts        自愈计数、空结果和有效数据判断
  ragEngine.ts           术语、示例、Schema 召回
  sqlGuard.ts            AST 只读安全网关
  dbExecutor.ts          SQLite/PostgreSQL/MySQL 执行与 Schema 探测
  metadataStore.ts       数据源、校准库、历史记录持久化
  sandboxDb.ts           内置电商沙箱数据
eval/                    80 题评测集（questions.jsonl=沙箱 30、questions.jd_ops.jsonl=jd_ops 40、questions.ecom_ops.jsonl=ecom_ops 10）与 runEval.ts
scripts/seed-jdops.mjs   把 project2 的指标语义层/示例库导入 jd_ops 数据源并发布为生效（参数：project2 目录）
scripts/seed-ecom-ops.mjs 写入 ecom_ops 的业务术语口径（GMV/退款/转化/时间口径等 19 条）
tests/run-tests.ts       17 项确定性安全/召回/结果信号测试
reports/                 评测报告
PRODUCT_CASE.md          产品复盘、简历与面试材料
```

## 8. 当前边界与后续重点

这是一个以“可信问数闭环”为目标的产品原型，不应直接作为多租户生产系统上线。当前主要边界：

- 尚无登录、租户、角色权限、操作审计与配额体系。
- 外部库密码保存在本地元数据的明文密码字段中。
- 真实 MySQL 上已有 50 题评测（jd_ops 40 + ecom_ops 10）；PostgreSQL 与更大规模（几十张表）Schema 的准确率仍未被验证。
- 还是单轮问数，缺少追问、看板协作、订阅与分享。
- 外部表很多时仍依赖关键词 Top-8 召回，缺少外键关系图和更强语义检索。
- 每次问数至少两次模型调用，尚无缓存、成本看板、限流与真实流式进度。

详细产品复盘、优先级路线和可直接使用的简历描述见 [PRODUCT_CASE.md](./PRODUCT_CASE.md)。
