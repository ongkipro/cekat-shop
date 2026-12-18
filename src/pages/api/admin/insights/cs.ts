import type { APIRoute } from 'astro';
import { answerInsights, csPerformanceReport } from '../../../../lib/insights.ts';

export const prerender = false;

/** Per-CS closing rate, Belum FU backlog, revenue, and WIB daily quota usage (PRD A48, REQ-287). */
export const GET: APIRoute = ({ locals, url }) =>
  answerInsights({ locals, url }, 'admin-insights-cs', (database, period, filter) =>
    csPerformanceReport(database, period, filter),
  );
