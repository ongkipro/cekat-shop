import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "../ui/chart";

/**
 * The dashboard's revenue chart, its own module so `AnalyticsDashboard`
 * loads it lazily: Recharts is the admin's largest chunk (330 KB, 97 KB
 * gzipped), and the KPI cards and "Action needed" paint without waiting.
 * Uses Volum semantic chart tokens + 12px axis floor for Light & Dark parity.
 */
export default function DashboardRevenueChart({
  data,
  hourly,
  compareLabel,
  formatValue,
}: {
  data: Array<{ date: string; revenue: number | null; compare?: number | null }>;
  hourly: boolean;
  /** The comparison line's legend label; absent when nothing is compared. */
  compareLabel?: string;
  formatValue: (value: number) => string;
}) {
  return (
    <ChartContainer
      config={{
        revenue: { label: "Periode ini", color: "var(--chart-1)" },
        compare: { label: compareLabel ?? "Pembanding", color: "var(--muted-foreground)" },
      }}
      className="h-full w-full"
    >
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
          <XAxis
            dataKey="date"
            tickFormatter={(value) => {
              const text = String(value);
              if (text.includes(":")) return text.split(" ")[1].substring(0, 2);
              const [year, month, day] = text.slice(0, 10).split("-");
              return year && month && day ? `${Number(day)}/${Number(month)}` : text;
            }}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
            dy={8}
            minTickGap={12}
          />
          {/* 76px: keeps "Rp1,4jt" and "Rp700rb" unclipped at 12px fontSize. */}
          <YAxis
            width={76}
            tickFormatter={(value) => formatValue(Number(value))}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
          />
          <ChartTooltip
            cursor={{ fill: "var(--accent)", fillOpacity: 0.45 }}
            content={<ChartTooltipContent />}
          />
          {hourly ? (
            <Line
              dataKey="revenue"
              type="monotone"
              stroke="var(--color-revenue)"
              strokeWidth={2}
              dot={false}
              connectNulls={false}
            />
          ) : (
            <Bar
              dataKey="revenue"
              fill="var(--color-revenue)"
              radius={[4, 4, 0, 0]}
              maxBarSize={32}
            />
          )}
          {compareLabel && (
            <Line
              dataKey="compare"
              type="monotone"
              stroke="var(--color-compare)"
              strokeWidth={1.75}
              strokeDasharray="5 4"
              dot={false}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </ChartContainer>
  );
}
