import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getProjectAccess, openTo } from '@/lib/auth/access';
import { HttpError, withAuth } from '@/lib/auth/guard';

export const dynamic = 'force-dynamic';

export const GET = withAuth({ scope: 'user' }, async (request, { user }) => {
  try {
    const { searchParams } = new URL(request.url);
    const timeRange = searchParams.get('timeRange') || '7d';
    const projectId = searchParams.get('projectId');
    const provider = searchParams.get('provider');
    const status = searchParams.get('status');

    let startDate = new Date();

    if (timeRange === '24h') {
      startDate.setHours(startDate.getHours() - 24);
    } else if (timeRange === '30d') {
      startDate.setDate(startDate.getDate() - 30);
    } else {
      startDate.setDate(startDate.getDate() - 7);
    }

    // Nobody sees the use of a project that they cannot open, not even administrators
    const projects = await db.projects.findMany({
      where: openTo(user.id),
      select: { id: true, name: true },
      orderBy: { createAt: 'desc' }
    });
    const projectIds = projects.map(({ id }) => id);

    const where = {
      projectId: { in: projectIds },
      createAt: {
        gte: startDate
      }
    };

    if (projectId && projectId !== 'all') {
      if (!(await getProjectAccess(user.id, projectId))) throw new HttpError(404, 'Not found');
      where.projectId = projectId;
    }
    if (provider && provider !== 'all') {
      where.provider = provider;
    }
    if (status && status !== 'all') {
      where.status = status;
    }

    const numbers = { inputTokens: true, outputTokens: true, totalTokens: true, latency: true };
    const by = { dateString: true, model: true, status: true };
    // The database adds up the days; only the chart of 24 hours needs the time of every call
    const logs =
      timeRange === '24h'
        ? (await db.llmUsageLogs.findMany({ where, select: { ...numbers, ...by, createAt: true } })).map(log => ({
            ...log,
            calls: 1
          }))
        : (await db.llmUsageLogs.groupBy({ by: Object.keys(by), where, _sum: numbers, _count: true })).map(
            ({ _sum, _count, ...group }) => ({ ...group, ..._sum, calls: _count })
          );

    const summary = {
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalCalls: 0,
      successCalls: 0,
      failedCalls: 0,
      totalLatency: 0,
      avgLatency: 0
    };

    const trendMap = new Map();
    const modelStats = {};

    logs.forEach(log => {
      summary.totalCalls += log.calls;
      summary.totalTokens += log.totalTokens;
      summary.inputTokens += log.inputTokens;
      summary.outputTokens += log.outputTokens;

      if (log.status === 'SUCCESS') {
        summary.successCalls += log.calls;
        summary.totalLatency += log.latency;
      } else {
        summary.failedCalls += log.calls;
      }

      // Sorted by this; the name on the chart has no year, and no day for hours
      const timeKey = timeRange === '24h' ? new Date(log.createAt).setMinutes(0, 0, 0) : log.dateString;
      const name =
        timeRange === '24h' ? `${String(new Date(timeKey).getHours()).padStart(2, '0')}:00` : timeKey.slice(5);

      if (!trendMap.has(timeKey)) trendMap.set(timeKey, { name, input: 0, output: 0 });
      trendMap.get(timeKey).input += log.inputTokens;
      trendMap.get(timeKey).output += log.outputTokens;

      const modelKey = log.model;
      if (!modelStats[modelKey]) {
        modelStats[modelKey] = { name: modelKey, value: 0 };
      }
      modelStats[modelKey].value += log.totalTokens;
    });

    if (summary.successCalls > 0) {
      summary.avgLatency = Math.round(summary.totalLatency / summary.successCalls);
    }
    summary.avgTokensPerCall = summary.totalCalls > 0 ? Math.round(summary.totalTokens / summary.totalCalls) : 0;
    summary.failureRate = summary.totalCalls > 0 ? summary.failedCalls / summary.totalCalls : 0;

    const trend = [...trendMap].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, point]) => point);
    const modelDistribution = Object.values(modelStats).sort((a, b) => b.value - a.value);

    const allLogs = await db.llmUsageLogs.groupBy({ by: ['provider'], where: { projectId: { in: projectIds } } });
    const providers = allLogs.map(log => log.provider).filter(Boolean);

    return NextResponse.json({
      summary,
      trend,
      modelDistribution,
      projects,
      providers
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error('Failed to fetch monitoring summary:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
});
