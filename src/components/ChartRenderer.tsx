import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ChartConfig, ChartType } from '../types.ts';

interface ChartRendererProps {
  chartType: ChartType;
  chartConfig: ChartConfig;
  columns: string[];
  rows: Record<string, unknown>[];
}

const CHART_COLORS = ['#2563EB', '#0EA5E9', '#16A34A', '#D97706', '#64748B', '#0F172A'];

function formatCellValue(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'number') {
    return Number.isInteger(val) ? val.toLocaleString('zh-CN') : val.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  }
  return String(val);
}

export function DataTable({
  columns,
  rows,
}: {
  columns: string[];
  rows: Record<string, unknown>[];
}) {
  if (columns.length === 0 || rows.length === 0) {
    return (
      <div className="py-12 text-center text-sm text-[#64748B]">
        查询结果集为空，暂无明细行可展示。
      </div>
    );
  }

  return (
    <div className="overflow-x-auto border border-[#E2E8F0] rounded-lg bg-white">
      <table className="w-full text-left border-collapse text-[13px]">
        <thead>
          <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC]">
            {columns.map((col) => {
              const firstNonNull = rows.find((r) => r[col] !== null && r[col] !== undefined)?.[col];
              const isNum = typeof firstNonNull === 'number';
              return (
                <th
                  key={col}
                  className={`px-3.5 py-2.5 font-mono text-xs font-semibold text-[#475569] whitespace-nowrap ${
                    isNum ? 'text-right' : 'text-left'
                  }`}
                >
                  {col}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-[#F1F5F9]">
          {rows.map((row, idx) => (
            <tr key={idx} className="hover:bg-[#F8FAFC] transition-colors">
              {columns.map((col) => {
                const val = row[col];
                const isNum = typeof val === 'number';
                return (
                  <td
                    key={col}
                    className={`px-3.5 py-2.5 text-[#0F172A] whitespace-nowrap max-w-[280px] truncate ${
                      isNum ? 'text-right font-mono tabular-nums' : 'text-left'
                    }`}
                    title={val !== null && val !== undefined ? String(val) : ''}
                  >
                    {formatCellValue(val)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ChartRenderer({
  chartType,
  chartConfig,
  columns,
  rows,
}: ChartRendererProps) {
  if (rows.length === 0) {
    return (
      <div className="py-12 text-center border border-[#E2E8F0] rounded-lg bg-[#F8FAFC] text-sm text-[#64748B]">
        未查询到符合条件的数据记录。
      </div>
    );
  }

  if (chartType === 'table' || chartConfig.yKeys.length === 0) {
    return <DataTable columns={columns} rows={rows} />;
  }

  // Normalize numeric Y values for Recharts
  const normalizedData = rows.map((row) => {
    const entry: Record<string, unknown> = { ...row };
    for (const yk of chartConfig.yKeys) {
      const raw = row[yk];
      entry[yk] = typeof raw === 'number' ? raw : Number(raw) || 0;
    }
    return entry;
  });

  if (chartType === 'kpi') {
    const firstRow = rows[0] ?? {};
    const metricKeys = columns;
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {metricKeys.map((key) => (
          <div
            key={key}
            className="border border-[#E2E8F0] rounded-lg bg-white p-5"
          >
            <div className="text-xs font-mono text-[#64748B] truncate">{key}</div>
            <div className="mt-2 text-2xl font-semibold text-[#0F172A] font-mono tabular-nums">
              {formatCellValue(firstRow[key])}
              {typeof firstRow[key] === 'number' && chartConfig.valueUnit ? (
                <span className="ml-1 text-sm font-normal text-[#64748B]">
                  {chartConfig.valueUnit}
                </span>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (chartType === 'pie') {
    const primaryY = chartConfig.yKeys[0];
    const pieData = normalizedData.slice(0, 10);
    return (
      <div className="border border-[#E2E8F0] rounded-lg bg-white p-5">
        <div className="text-sm font-medium text-[#0F172A] mb-4">{chartConfig.title}</div>
        <div className="h-[320px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={pieData}
                dataKey={primaryY}
                nameKey={chartConfig.xKey}
                cx="50%"
                cy="50%"
                innerRadius={62}
                outerRadius={112}
                paddingAngle={2}
              >
                {pieData.map((_, idx) => (
                  <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                ))}
              </Pie>
              <Tooltip
                contentStyle={{
                  backgroundColor: '#FFFFFF',
                  borderColor: '#E2E8F0',
                  borderRadius: '8px',
                  fontSize: '12px',
                }}
              />
              <Legend wrapperStyle={{ fontSize: '12px' }} />
            </PieChart>
          </ResponsiveContainer>
        </div>
      </div>
    );
  }

  if (chartType === 'line') {
    return (
      <div className="border border-[#E2E8F0] rounded-lg bg-white p-5">
        <div className="text-sm font-medium text-[#0F172A] mb-4">{chartConfig.title}</div>
        <div className="h-[320px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={normalizedData} margin={{ top: 8, right: 20, left: 8, bottom: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
              <XAxis
                dataKey={chartConfig.xKey}
                tick={{ fontSize: 12, fill: '#64748B' }}
                axisLine={{ stroke: '#E2E8F0' }}
                tickLine={false}
              />
              <YAxis
                tick={{ fontSize: 12, fill: '#64748B' }}
                axisLine={false}
                tickLine={false}
                width={64}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#FFFFFF',
                  borderColor: '#E2E8F0',
                  borderRadius: '8px',
                  fontSize: '12px',
                }}
              />
              <Legend wrapperStyle={{ fontSize: '12px' }} />
              {chartConfig.yKeys.map((yk, idx) => (
                <Line
                  key={yk}
                  type="monotone"
                  dataKey={yk}
                  stroke={CHART_COLORS[idx % CHART_COLORS.length]}
                  strokeWidth={2}
                  dot={{ r: 3.5, strokeWidth: 1.5 }}
                  activeDot={{ r: 5 }}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
    );
  }

  // Default: Bar Chart
  return (
    <div className="border border-[#E2E8F0] rounded-lg bg-white p-5">
      <div className="text-sm font-medium text-[#0F172A] mb-4">{chartConfig.title}</div>
      <div className="h-[320px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={normalizedData} margin={{ top: 8, right: 20, left: 8, bottom: 8 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
            <XAxis
              dataKey={chartConfig.xKey}
              tick={{ fontSize: 12, fill: '#64748B' }}
              axisLine={{ stroke: '#E2E8F0' }}
              tickLine={false}
            />
            <YAxis
              tick={{ fontSize: 12, fill: '#64748B' }}
              axisLine={false}
              tickLine={false}
              width={64}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: '#FFFFFF',
                borderColor: '#E2E8F0',
                borderRadius: '8px',
                fontSize: '12px',
              }}
            />
            <Legend wrapperStyle={{ fontSize: '12px' }} />
            {chartConfig.yKeys.map((yk, idx) => (
              <Bar
                key={yk}
                dataKey={yk}
                fill={CHART_COLORS[idx % CHART_COLORS.length]}
                radius={[4, 4, 0, 0]}
                maxBarSize={44}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
