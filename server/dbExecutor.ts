import net from 'net';
import mysql from 'mysql2/promise';
import pg from 'pg';
import type { DataSourceCreatePayload, TableSchema } from '../src/types.ts';
import type { DataSourceRecord } from './metadataStore.ts';
import { getSandboxDb } from './sandboxDb.ts';

const MAX_ROWS = 500;

export interface ExecutionResult {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
}

export function validateExternalHost(host: string): void {
  const trimmed = host.trim().toLowerCase();
  if (!trimmed) {
    throw new Error('数据库主机地址不能为空。');
  }
  // Block cloud instance metadata endpoints & link-local addresses
  if (
    trimmed === '169.254.169.254' ||
    trimmed === 'metadata.google.internal' ||
    trimmed === '100.100.100.200' ||
    trimmed.startsWith('169.254.')
  ) {
    throw new Error('不允许连接云元数据保留地址或链路本地地址。');
  }
  if (net.isIP(trimmed) === 6 && (trimmed === '::1' || trimmed.startsWith('fe80:'))) {
    throw new Error('不允许连接受限本地地址。');
  }
}

export async function testAndIntrospectConnection(
  config: Pick<
    DataSourceCreatePayload,
    'dialect' | 'host' | 'port' | 'databaseName' | 'username' | 'password' | 'ssl'
  >
): Promise<TableSchema[]> {
  validateExternalHost(config.host);

  if (config.dialect === 'postgresql') {
    const client = new pg.Client({
      host: config.host.trim(),
      port: config.port || 5432,
      database: config.databaseName.trim(),
      user: config.username.trim(),
      password: config.password,
      ssl: config.ssl ? { rejectUnauthorized: false } : false,
      connectionTimeoutMillis: 8000,
    });
    await client.connect();
    try {
      const res = await client.query(`
        SELECT
          t.table_schema,
          t.table_name,
          obj_description((quote_ident(t.table_schema) || '.' || quote_ident(t.table_name))::regclass, 'pg_class') AS table_comment,
          c.column_name,
          c.data_type,
          c.is_nullable,
          col_description((quote_ident(t.table_schema) || '.' || quote_ident(t.table_name))::regclass, c.ordinal_position) AS column_comment
        FROM information_schema.tables t
        JOIN information_schema.columns c
          ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE t.table_schema NOT IN ('pg_catalog', 'information_schema')
          AND t.table_type IN ('BASE TABLE', 'VIEW')
        ORDER BY t.table_schema, t.table_name, c.ordinal_position
        LIMIT 800
      `);

      const map = new Map<string, TableSchema>();
      for (const r of res.rows) {
        const fullName =
          r.table_schema === 'public' ? r.table_name : `${r.table_schema}.${r.table_name}`;
        if (!map.has(fullName)) {
          map.set(fullName, {
            name: fullName,
            comment: r.table_comment || undefined,
            columns: [],
          });
        }
        map.get(fullName)!.columns.push({
          name: r.column_name,
          type: String(r.data_type).toUpperCase(),
          comment: r.column_comment || undefined,
          nullable: r.is_nullable === 'YES',
        });
      }
      return Array.from(map.values());
    } finally {
      await client.end().catch(() => {});
    }
  }

  if (config.dialect === 'mysql') {
    const conn = await mysql.createConnection({
      host: config.host.trim(),
      port: config.port || 3306,
      database: config.databaseName.trim(),
      user: config.username.trim(),
      password: config.password,
      ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
      connectTimeout: 8000,
      decimalNumbers: true,
      dateStrings: true,
      // MySQL 8 的 caching_sha2_password 在非 TLS 连接上需要取服务端公钥；本工具默认本地/内网使用
      allowPublicKeyRetrieval: true,
    });
    try {
      const [rows] = await conn.query<mysql.RowDataPacket[]>(
        `
        SELECT
          t.TABLE_NAME AS table_name,
          t.TABLE_COMMENT AS table_comment,
          t.TABLE_ROWS AS table_rows,
          c.COLUMN_NAME AS column_name,
          c.DATA_TYPE AS data_type,
          c.IS_NULLABLE AS is_nullable,
          c.COLUMN_KEY AS column_key,
          c.COLUMN_COMMENT AS column_comment
        FROM information_schema.tables t
        JOIN information_schema.columns c
          ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
        WHERE t.TABLE_SCHEMA = ?
        ORDER BY t.TABLE_NAME, c.ORDINAL_POSITION
        LIMIT 3000
      `,
        [config.databaseName.trim()]
      );

      const map = new Map<string, TableSchema>();
      for (const r of rows) {
        const tableName = String(r.table_name);
        if (!map.has(tableName)) {
          map.set(tableName, {
            name: tableName,
            comment: r.table_comment ? String(r.table_comment) : undefined,
            rowCount: r.table_rows !== null && r.table_rows !== undefined ? Number(r.table_rows) : undefined,
            columns: [],
          });
        }
        map.get(tableName)!.columns.push({
          name: String(r.column_name),
          type: String(r.data_type).toUpperCase(),
          comment: r.column_comment ? String(r.column_comment) : undefined,
          isPrimaryKey: r.column_key === 'PRI',
          nullable: r.is_nullable === 'YES',
        });
      }
      return Array.from(map.values());
    } finally {
      await conn.end().catch(() => {});
    }
  }

  throw new Error(`不支持的外部数据库类型: ${config.dialect}`);
}

export async function executeReadOnlySql(
  dataSource: DataSourceRecord,
  sql: string
): Promise<ExecutionResult> {
  if (dataSource.isBuiltIn && dataSource.dialect === 'sqlite') {
    const db = await getSandboxDb();
    const res = db.exec(sql);
    if (!res.length) {
      return { columns: [], rows: [], rowCount: 0, truncated: false };
    }
    const { columns, values } = res[0];
    const truncated = values.length > MAX_ROWS;
    const sliced = values.slice(0, MAX_ROWS);
    const rows = sliced.map((vals) => {
      const obj: Record<string, unknown> = {};
      columns.forEach((col, i) => {
        obj[col] = vals[i];
      });
      return obj;
    });
    return {
      columns,
      rows,
      rowCount: rows.length,
      truncated,
    };
  }

  if (dataSource.dialect === 'postgresql') {
    validateExternalHost(dataSource.host || '');
    const client = new pg.Client({
      host: dataSource.host,
      port: dataSource.port || 5432,
      database: dataSource.databaseName,
      user: dataSource.username,
      password: dataSource.password,
      ssl: dataSource.ssl ? { rejectUnauthorized: false } : false,
      connectionTimeoutMillis: 8000,
    });
    await client.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout = '10000'");
      const result = await client.query(sql);
      await client.query('ROLLBACK');
      const columns = result.fields.map((f) => f.name);
      const truncated = result.rows.length > MAX_ROWS;
      const rows = result.rows.slice(0, MAX_ROWS);
      return {
        columns,
        rows,
        rowCount: rows.length,
        truncated,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      await client.end().catch(() => {});
    }
  }

  if (dataSource.dialect === 'mysql') {
    validateExternalHost(dataSource.host || '');
    const conn = await mysql.createConnection({
      host: dataSource.host,
      port: dataSource.port || 3306,
      database: dataSource.databaseName,
      user: dataSource.username,
      password: dataSource.password,
      ssl: dataSource.ssl ? { rejectUnauthorized: false } : undefined,
      connectTimeout: 8000,
      decimalNumbers: true,
      dateStrings: true,
      // MySQL 8 的 caching_sha2_password 在非 TLS 连接上需要取服务端公钥；本工具默认本地/内网使用
      allowPublicKeyRetrieval: true,
    });
    try {
      // MySQL 8 服务端执行时限（毫秒，只作用于 SELECT）。比 mysql2 的 timeout（连接空闲超时）
      // 可靠：慢查询会在数据库侧被真正中断，而不是让连接一直挂着等结果。
      await conn.query('SET SESSION max_execution_time = 10000');
      await conn.query('START TRANSACTION READ ONLY');
      const [rowsRaw, fields] = await conn.query<mysql.RowDataPacket[]>({
        sql,
        timeout: 15000,
      });
      await conn.query('ROLLBACK');
      const allRows = Array.isArray(rowsRaw) ? rowsRaw : [];
      const columns = Array.isArray(fields)
        ? fields.map((f) => f.name)
        : allRows[0]
          ? Object.keys(allRows[0])
          : [];
      const truncated = allRows.length > MAX_ROWS;
      const rows = allRows.slice(0, MAX_ROWS);
      return {
        columns,
        rows,
        rowCount: rows.length,
        truncated,
      };
    } catch (err) {
      // 超时/中断后，服务端查询可能仍在跑；直接销毁连接，避免 ROLLBACK 继续排队等待。
      conn.destroy();
      throw err;
    } finally {
      await conn.end().catch(() => {});
    }
  }

  throw new Error(`Unsupported dialect: ${dataSource.dialect}`);
}

export async function previewTableSample(
  dataSource: DataSourceRecord,
  tableName: string
): Promise<ExecutionResult> {
  // Whitelist check against known table schemas & blockedTables
  const allowedTable = dataSource.tables.find((t) => t.name === tableName);
  if (!allowedTable) {
    throw new Error(`未找到表 "${tableName}"。`);
  }
  const isBlocked = dataSource.blockedTables.some(
    (b) => b.toLowerCase() === tableName.toLowerCase()
  );
  if (isBlocked) {
    throw new Error(`表 "${tableName}" 已被配置为敏感受控表，禁止预览样本数据。`);
  }

  const quoteIdent = (ident: string) => {
    if (dataSource.dialect === 'mysql') {
      return ident
        .split('.')
        .map((p) => `\`${p.replace(/`/g, '')}\``)
        .join('.');
    }
    return ident
      .split('.')
      .map((p) => `"${p.replace(/"/g, '')}"`)
      .join('.');
  };

  const sql = `SELECT * FROM ${quoteIdent(allowedTable.name)} LIMIT 12`;
  return executeReadOnlySql(dataSource, sql);
}
