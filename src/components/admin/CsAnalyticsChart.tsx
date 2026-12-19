import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "../ui/chart";
import { insightsMoney, insightsNumber, insightsPercent } from "../../lib/insights-view";
import { formatSlaDuration } from "../../lib/cs-sla";
import type { CsDailyTrendPoint } from "../../lib/insights";

export type CsChartMetric = "sla_rate" | "avg_response_minutes" | "orders_closing" | "revenue";

export default function CsAnalyticsChart({
  series,
  metric,
  responseTargetMinutes,
}: {
  series: CsDailyTrendPoint[];
  metric: CsChartMetric;
  responseTargetMinutes: number;
}) {
  if (metric === "orders_closing") {
    return (
      <ChartContainer
        config={{
          orders: { label: "Total Order", color: "var(--chart-2)" },
          closing_orders: { label: "Closing", color: "var(--chart-1)" },
        }}
        className="h-64 w-full"
      >
        <BarChart data={series} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
          <XAxis
            dataKey="date"
            tickFormatter={(date: string) => date.slice(5)}
            minTickGap={24}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
          />
          <YAxis
            width={48}
            domain={[0, "auto"]}
            allowDecimals={false}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
            tickFormatter={(value: number) => insightsNumber(value)}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                formatter={(value) => insightsNumber(Number(value))}
              />
            }
          />
          <Bar
            dataKey="orders"
            name="Total Order"
            fill="var(--chart-2)"
            radius={[3, 3, 0, 0]}
            isAnimationActive={false}
          />
          <Bar
            dataKey="closing_orders"
            name="Closing"
            fill="var(--chart-1)"
            radius={[3, 3, 0, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </ChartContainer>
    );
  }

  const label =
    metric === "sla_rate"
      ? "SLA Respon (%)"
      : metric === "avg_response_minutes"
        ? "Avg Respon (mnt)"
        : "Omzet (Rp)";

  const strokeColor =
    metric === "sla_rate"
      ? "var(--chart-1)"
      : metric === "avg_response_minutes"
        ? "var(--chart-3)"
        : "var(--chart-1)";

  const maxResponse =
    metric === "avg_response_minutes"
      ? Math.max(
          responseTargetMinutes * 1.4,
          ...series.map((point) => point.avg_response_minutes ?? 0),
        )
      : undefined;

  const nonNullCount = series.filter((point) => {
    const val = point[metric];
    return typeof val === "number" && Number.isFinite(val) && (metric === "avg_response_minutes" || val > 0);
  }).length;

  return (
    <ChartContainer
      config={{ [metric]: { label, color: strokeColor } }}
      className="h-64 w-full"
    >
      <LineChart data={series} accessibilityLayer>
        <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
        <XAxis
          dataKey="date"
          tickFormatter={(date: string) => date.slice(5)}
          minTickGap={24}
          tickLine={false}
          axisLine={false}
          tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
        />
        <YAxis
          width={metric === "revenue" ? 68 : 54}
          domain={
            metric === "sla_rate"
              ? [0, 100]
              : metric === "avg_response_minutes" && maxResponse
                ? [0, Math.ceil(maxResponse)]
                : [0, "auto"]
          }
          tickLine={false}
          axisLine={false}
          tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
          tickFormatter={(value: number) => {
            if (metric === "sla_rate") return `${value}%`;
            if (metric === "avg_response_minutes") return `${insightsNumber(value)}m`;
            return new Intl.NumberFormat("id-ID", { notation: "compact" }).format(value);
          }}
        />
        <ChartTooltip
          content={
            <ChartTooltipContent
              formatter={(value) => {
                const numVal = Number(value);
                if (metric === "sla_rate") return insightsPercent(numVal);
                if (metric === "avg_response_minutes") return formatSlaDuration(numVal);
                return insightsMoney(numVal);
              }}
            />
          }
        />
        {metric === "avg_response_minutes" && (
          <ReferenceLine
            y={responseTargetMinutes}
            stroke="var(--destructive)"
            strokeDasharray="4 4"
            label={{
              value: `Target ${responseTargetMinutes}m`,
              position: "insideTopRight",
              dy: -16,
              fill: "var(--destructive)",
              fontSize: 12,
            }}
          />
        )}
        <Line
          dataKey={metric}
          name={label}
          type="linear"
          stroke={strokeColor}
          strokeWidth={2}
          dot={nonNullCount <= 3 ? { r: 3, fill: strokeColor } : false}
          connectNulls
          isAnimationActive={false}
        />
      </LineChart>
    </ChartContainer>
  );
}
