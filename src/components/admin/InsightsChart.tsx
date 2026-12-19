import { Line, LineChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '../ui/chart';
import { insightsMoney, insightsNumber } from '../../lib/insights-view';

export default function InsightsChart({ series, metric }: {
  series: Array<{ date: string; orders: number; leads: number; revenue: number; meta_purchases: number }>;
  metric: 'orders' | 'leads' | 'revenue' | 'meta_purchases';
}) {
  const label = { orders: 'Orders', leads: 'Leads', revenue: 'Revenue', meta_purchases: 'Purchase ke Meta' }[metric];
  return <ChartContainer config={{ [metric]: { label, color: 'var(--chart-1)' } }} className="h-64 w-full">
    <LineChart data={series} accessibilityLayer>
      <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
      <XAxis
        dataKey="date"
        tickFormatter={(date: string) => date.slice(5)}
        minTickGap={30}
        tickLine={false}
        axisLine={false}
        tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
      />
      <YAxis
        width={68}
        domain={[0, 'auto']}
        tickLine={false}
        axisLine={false}
        tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
        tickFormatter={(value: number) => metric === 'revenue' ? new Intl.NumberFormat('id-ID', { notation: 'compact' }).format(value) : insightsNumber(value)}
      />
      <ChartTooltip content={<ChartTooltipContent formatter={(value) => metric === 'revenue' ? insightsMoney(Number(value)) : insightsNumber(Number(value))} />} />
      <Line dataKey={metric} name={label} type="linear" stroke="var(--chart-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
    </LineChart>
  </ChartContainer>;
}
