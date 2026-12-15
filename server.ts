import 'dotenv/config';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import type { ClarificationHandling, DataSourceCreatePayload } from './src/types.ts';
import { previewTableSample, testAndIntrospectConnection } from './server/dbExecutor.ts';
import { runTextToSqlPipeline, suggestCalibrationFromSchema } from './server/geminiSqlAgent.ts';
import {
  findFixedQuery,
  listFixedQuestions,
  runFixedQuery,
} from './server/fixedQueries.ts';
import { validateReadOnlySql } from './server/sqlGuard.ts';
import {
  createDataSource,
  deleteDataSource,
  deleteGlossaryTerm,
  deleteSqlExample,
  getDataSourceById,
  getMetaDb,
  listDataSources,
  listGlossaryTerms,
  listQueryHistory,
  listSqlExamples,
  saveQueryHistory,
  updateDataSourceBlockedTables,
  updateDataSourceConnection,
  updateDataSourceSchema,
  upsertGlossaryTerm,
  upsertSqlExample,
  type DataSourceRecord,
} from './server/metadataStore.ts';
import { getSandboxDb } from './server/sandboxDb.ts';

/** 表单里真正用于建立连接的那部分字段 */
type ConnectionForm = Pick<
  DataSourceCreatePayload,
  'dialect' | 'host' | 'port' | 'databaseName' | 'username' | 'password' | 'ssl'
>;

function hasRequiredFields(body: Partial<DataSourceCreatePayload>): boolean {
  return Boolean(body.name && body.dialect && body.host && body.databaseName && body.username);
}

/** 把前端提交的表单归一成连接参数，统一端口默认值 */
function toConnectionForm(
  body: Partial<DataSourceCreatePayload>,
  password: string = body.password ?? ''
): ConnectionForm {
  const dialect = body.dialect as 'mysql' | 'postgresql';
  return {
    dialect,
    host: body.host ?? '',
    port: Number(body.port) || (dialect === 'postgresql' ? 5432 : 3306),
    databaseName: body.databaseName ?? '',
    username: body.username ?? '',
    password,
    ssl: Boolean(body.ssl),
  };
}

function connectionFromRecord(ds: DataSourceRecord): ConnectionForm {
  const dialect = ds.dialect as 'mysql' | 'postgresql';
  return {
    dialect,
    host: ds.host ?? '',
    port: ds.port || (dialect === 'postgresql' ? 5432 : 3306),
    databaseName: ds.databaseName ?? '',
    username: ds.username ?? '',
    password: ds.password ?? '',
    ssl: Boolean(ds.ssl),
  };
}

async function bootstrapServer() {
  // Initialize embedded SQLite databases before handling traffic
  await getSandboxDb();
  await getMetaDb();

  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // --- Data Sources API ---
  app.get('/api/datasources', async (_req, res) => {
    try {
      const list = await listDataSources();
      res.json({ dataSources: list });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取数据源失败' });
    }
  });

  app.post('/api/datasources/test', async (req, res) => {
    try {
      const body = req.body as Partial<DataSourceCreatePayload>;
      if (!body.dialect || !body.host || !body.databaseName || !body.username) {
        res.status(400).json({ error: '请填写完整的数据库类型、主机地址、数据库名与用户名。' });
        return;
      }
      const tables = await testAndIntrospectConnection(toConnectionForm(body));
      res.json({ ok: true, tableCount: tables.length, tables });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '连接外部数据库失败，请检查地址与凭据。',
      });
    }
  });

  app.post('/api/datasources', async (req, res) => {
    try {
      const body = req.body as Partial<DataSourceCreatePayload>;
      if (!hasRequiredFields(body)) {
        res.status(400).json({ error: '请填写完整的连接名称、库类型、地址、数据库名及用户名。' });
        return;
      }
      const payload: DataSourceCreatePayload = {
        ...toConnectionForm(body),
        name: body.name!,
        blockedTables: Array.isArray(body.blockedTables) ? body.blockedTables : [],
      };
      const tables = await testAndIntrospectConnection(payload);
      const created = await createDataSource(payload, tables);
      res.status(201).json({ dataSource: created });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '保存并连接数据源失败。',
      });
    }
  });

  app.put('/api/datasources/:id', async (req, res) => {
    try {
      const existing = await getDataSourceById(req.params.id, true);
      if (!existing || existing.isBuiltIn) {
        res.status(404).json({ error: '未找到可编辑的外部数据源' });
        return;
      }
      const body = req.body as Partial<DataSourceCreatePayload>;
      if (!hasRequiredFields(body)) {
        res.status(400).json({ error: '请填写完整的连接名称、库类型、地址、数据库名及用户名。' });
        return;
      }
      const effectivePassword =
        body.password !== undefined && body.password !== ''
          ? body.password
          : existing.password ?? '';

      const tables = await testAndIntrospectConnection(toConnectionForm(body, effectivePassword));
      const updated = await updateDataSourceConnection(
        req.params.id,
        { ...toConnectionForm(body), name: body.name! },
        tables
      );
      res.json({ dataSource: updated });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '更新并重连数据源失败。',
      });
    }
  });

  app.patch('/api/datasources/:id/blocked-tables', async (req, res) => {
    try {
      const blockedTables = Array.isArray(req.body?.blockedTables)
        ? req.body.blockedTables.map(String)
        : [];
      const updated = await updateDataSourceBlockedTables(req.params.id, blockedTables);
      if (!updated) {
        res.status(404).json({ error: '未找到对应数据源' });
        return;
      }
      res.json({ dataSource: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '更新敏感表配置失败' });
    }
  });

  app.post('/api/datasources/:id/sync', async (req, res) => {
    try {
      const ds = await getDataSourceById(req.params.id, true);
      if (!ds) {
        res.status(404).json({ error: '未找到对应数据源' });
        return;
      }
      if (ds.isBuiltIn) {
        res.json({ dataSource: ds });
        return;
      }
      const tables = await testAndIntrospectConnection(connectionFromRecord(ds));
      const updated = await updateDataSourceSchema(ds.id, tables);
      res.json({ dataSource: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '同步 Schema 失败' });
    }
  });

  app.delete('/api/datasources/:id', async (req, res) => {
    try {
      const ok = await deleteDataSource(req.params.id);
      if (!ok) {
        res.status(400).json({ error: '内置沙箱库不可删除或数据源不存在' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除数据源失败' });
    }
  });

  app.get('/api/datasources/:id/tables/:tableName/preview', async (req, res) => {
    try {
      const ds = await getDataSourceById(req.params.id, true);
      if (!ds) {
        res.status(404).json({ error: '未找到数据源' });
        return;
      }
      const preview = await previewTableSample(ds, req.params.tableName);
      res.json(preview);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '预览表数据失败' });
    }
  });

  // --- Business Glossary API ---
  app.get('/api/glossary', async (req, res) => {
    try {
      const dataSourceId = String(req.query.dataSourceId || 'sandbox-ecommerce');
      const includeDrafts = req.query.includeDrafts === '1' || req.query.includeDrafts === 'true';
      const terms = await listGlossaryTerms(dataSourceId, includeDrafts);
      res.json({ terms });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '获取术语库失败' });
    }
  });

  app.post('/api/glossary', async (req, res) => {
    try {
      const { id, dataSourceId, term, aliases, definition, sqlFormula, status } = req.body ?? {};
      if (!dataSourceId || !term || !definition || !sqlFormula) {
        res.status(400).json({ error: '术语名称、口径定义和 SQL 公式不能为空。' });
        return;
      }
      const saved = await upsertGlossaryTerm({
        id,
        dataSourceId: String(dataSourceId),
        term: String(term),
        aliases: Array.isArray(aliases)
          ? aliases.map(String)
          : String(aliases || '')
              .split(/[,，/]/)
              .map((s) => s.trim())
              .filter(Boolean),
        definition: String(definition),
        sqlFormula: String(sqlFormula),
        status: status === 'active' ? 'active' : 'draft',
      });
      res.json({ term: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '保存术语失败' });
    }
  });

  app.delete('/api/glossary/:id', async (req, res) => {
    try {
      await deleteGlossaryTerm(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除术语失败' });
    }
  });

  // --- Standard SQL Examples API ---
  app.get('/api/examples', async (req, res) => {
    try {
      const dataSourceId = String(req.query.dataSourceId || 'sandbox-ecommerce');
      const includeDrafts = req.query.includeDrafts === '1' || req.query.includeDrafts === 'true';
      const examples = await listSqlExamples(dataSourceId, includeDrafts);
      res.json({ examples });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '获取标准 SQL 示例失败' });
    }
  });

  app.post('/api/examples', async (req, res) => {
    try {
      const { id, dataSourceId, question, sql, tablesUsed, notes, status } = req.body ?? {};
      if (!dataSourceId || !question || !sql) {
        res.status(400).json({ error: '示例问题和标准 SQL 不能为空。' });
        return;
      }
      const nextStatus = status === 'active' ? 'active' : 'draft';
      if (nextStatus === 'active') {
        const ds = await getDataSourceById(String(dataSourceId));
        if (!ds) {
          res.status(404).json({ error: '未找到对应数据源，无法发布 SQL 示例。' });
          return;
        }
        const guard = validateReadOnlySql(String(sql), ds.dialect, ds.blockedTables);
        if (!guard.allowed) {
          res.status(400).json({ error: `发布前校验未通过：${guard.reason}` });
          return;
        }
      }
      const saved = await upsertSqlExample({
        id,
        dataSourceId: String(dataSourceId),
        question: String(question),
        sql: String(sql),
        tablesUsed: Array.isArray(tablesUsed) ? tablesUsed.map(String) : [],
        notes: notes ? String(notes) : undefined,
        status: nextStatus,
      });
      res.json({ example: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '保存 SQL 示例失败' });
    }
  });

  app.delete('/api/examples/:id', async (req, res) => {
    try {
      await deleteSqlExample(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除 SQL 示例失败' });
    }
  });

  app.post('/api/calibration/suggest', async (req, res) => {
    try {
      const dataSourceId = String(req.body?.dataSourceId || '');
      if (!dataSourceId) {
        res.status(400).json({ error: '缺少 dataSourceId 参数。' });
        return;
      }
      const ds = await getDataSourceById(dataSourceId, true);
      if (!ds) {
        res.status(404).json({ error: '未找到数据源。' });
        return;
      }
      const suggestion = await suggestCalibrationFromSchema(ds);
      res.json(suggestion);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '生成口径建议失败，请稍后重试。',
      });
    }
  });

  // --- Query History & Text-to-SQL Execution API ---
  app.get('/api/fixed-queries', async (req, res) => {
    try {
      const dataSourceId = String(req.query.dataSourceId || 'sandbox-ecommerce');
      const ds = await getDataSourceById(dataSourceId, false);
      if (!ds) {
        res.status(404).json({ error: '所选数据源不存在。' });
        return;
      }
      res.json({ questions: listFixedQuestions(ds) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '读取常用问题失败，请稍后重试。',
      });
    }
  });

  app.get('/api/history', async (req, res) => {
    try {
      const dataSourceId = String(req.query.dataSourceId || 'sandbox-ecommerce');
      const history = await listQueryHistory(dataSourceId, 25);
      res.json({ history });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取历史记录失败' });
    }
  });

  app.post('/api/query', async (req, res) => {
    try {
      const dataSourceId = String(req.body?.dataSourceId || 'sandbox-ecommerce');
      const question = String(req.body?.question || '').trim();
      if (!question) {
        res.status(400).json({ error: '请输入您想要查询的业务问题。' });
        return;
      }

      const ds = await getDataSourceById(dataSourceId, true);
      if (!ds) {
        res.status(404).json({ error: '所选数据源不存在。' });
        return;
      }

      const allowClarify = req.body?.allowClarify !== false;
      const rawClarify = req.body?.clarify;
      let clarify: ClarificationHandling | undefined;
      if (rawClarify && typeof rawClarify === 'object' && typeof rawClarify.question === 'string') {
        const asked = rawClarify.question.trim().slice(0, 300);
        const answer =
          typeof rawClarify.answer === 'string' ? rawClarify.answer.trim().slice(0, 500) : '';
        const skipped = rawClarify.skipped === true;
        if (asked && (skipped || answer)) {
          clarify = { question: asked, ...(skipped ? { skipped: true } : { answer }) };
        }
      }

      // 常用问题优先走确定性固定查询：命中即直接执行预置 SQL，不调用大模型
      if (!clarify) {
        const fixed = findFixedQuery(question, ds);
        if (fixed) {
          try {
            const fixedResult = await runFixedQuery(ds, fixed);
            if (fixedResult) {
              try {
                await saveQueryHistory(fixedResult);
              } catch {
                // 历史记录写入失败不影响本次查询结果
              }
              res.json({ result: fixedResult });
              return;
            }
          } catch {
            // 固定查询失败（或无数据），继续交给 AI 兜底
          }
        }
      }

      const result = await runTextToSqlPipeline(ds, question, { allowClarify, clarify });
      res.json({ result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '智能问数服务异常，请稍后重试。';
      res.status(500).json({ error: msg });
    }
  });

  // Mount Vite dev middleware or serve static dist/
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`QueryPulse server listening on http://0.0.0.0:${port}`);
  });
}

bootstrapServer().catch((err) => {
  console.error('Failed to start QueryPulse server:', err);
  process.exit(1);
});
