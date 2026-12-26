import { NextResponse } from 'next/server';
import {
  getDatasets,
  getBalancedDatasetsByTags,
  getTagsWithDatasetCounts,
  getDatasetsBatch,
  getBalancedDatasetIds,
  getDatasetsByIds,
  getDatasetsByIdsBatch
} from '@/lib/db/datasets';
import { assertInProject } from '@/lib/auth/access';
import { HttpError, withAuth } from '@/lib/auth/guard';

/**
 * 获取导出数据集
 */
export const GET = withAuth({ scope: 'project' }, async (request, { params }) => {
  try {
    const { projectId } = params;
    const { searchParams } = new URL(request.url);

    // 验证项目ID
    if (!projectId) {
      return NextResponse.json({ error: 'Project ID cannot be empty' }, { status: 400 });
    }

    const confirmedParam = searchParams.get('confirmed');
    const confirmed = confirmedParam === null ? undefined : confirmedParam === 'true';

    // 获取标签统计信息
    const tagStats = await getTagsWithDatasetCounts(projectId, confirmed);
    return NextResponse.json(tagStats);
  } catch (error) {
    console.error('Failed to get tag statistics:', String(error));
    return NextResponse.json(
      {
        error: error.message || 'Failed to get tag statistics'
      },
      { status: 500 }
    );
  }
});

/**
 * 获取标签统计信息
 */
export const POST = withAuth({ scope: 'project' }, async (request, { params }) => {
  try {
    const { projectId } = params;
    const body = await request.json();

    // 验证项目ID
    if (!projectId) {
      return NextResponse.json({ error: 'Project ID cannot be empty' }, { status: 400 });
    }

    let status = body.status;
    let confirmed = undefined;
    if (status === 'confirmed') confirmed = true;
    if (status === 'unconfirmed') confirmed = false;

    // 检查是否是分批导出模式
    const batchMode = body.batchMode ? 'true' : 'false';
    const offset = body.offset ?? 0;
    const batchSize = body.batchSize ?? 1000;

    // 检查是否是平衡导出
    const balanceMode = body.balanceMode ? 'true' : 'false';
    const balanceConfig = body.balanceConfig;

    // 检查是否有选中的数据集 ID
    const selectedIds = body.selectedIds || [];
    if (!Array.isArray(selectedIds) || !selectedIds.every(id => typeof id === 'string'))
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    // Later batches leave out what was deleted since the first; the queries below read this project only
    if (batchMode !== 'true' || !(offset > 0)) await assertInProject(projectId, 'datasets', selectedIds);

    // A page from before an update counts rows, and would get the first batch again and again
    if (offset > 0 && selectedIds.length === 0)
      return NextResponse.json({ error: 'Reload the page and export again' }, { status: 400 });

    if (batchMode === 'true') {
      // 分批导出模式
      if (selectedIds.length > 0) {
        // 按选中 ID 分批导出
        const datasets = await getDatasetsByIdsBatch(projectId, selectedIds, offset, batchSize);
        return NextResponse.json({
          data: datasets,
          hasMore: offset + batchSize < selectedIds.length,
          offset: offset + batchSize
        });
      } else if (balanceMode === 'true' && balanceConfig) {
        // 平衡分批导出
        const parsedConfig = typeof balanceConfig === 'string' ? JSON.parse(balanceConfig) : balanceConfig;
        // The choice is made once. The next batches ask for these ids, whatever is added or deleted meanwhile
        const ids = await getBalancedDatasetIds(projectId, parsedConfig, confirmed);
        return NextResponse.json({
          data: await getDatasetsByIdsBatch(projectId, ids, 0, batchSize),
          hasMore: batchSize < ids.length,
          offset: batchSize,
          selectedIds: ids
        });
      } else {
        // 常规分批导出
        const { after } = body;
        const isValid = typeof after?.id === 'string' && !Number.isNaN(Date.parse(after.createAt));
        if (after && !isValid) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
        const last = after && { id: after.id, createAt: new Date(after.createAt) };
        const datasets = await getDatasetsBatch(projectId, confirmed, last, batchSize);
        const { id, createAt } = datasets.at(-1) ?? {};
        return NextResponse.json({
          data: datasets,
          hasMore: datasets.length === batchSize,
          after: id && { id, createAt }
        });
      }
    } else {
      // 传统一次性导出模式（保持向后兼容）
      if (selectedIds.length > 0) {
        // 按选中 ID 导出
        const datasets = await getDatasetsByIds(projectId, selectedIds);
        return NextResponse.json(datasets);
      } else if (balanceMode === 'true' && balanceConfig) {
        // 平衡导出模式
        const parsedConfig = typeof balanceConfig === 'string' ? JSON.parse(balanceConfig) : balanceConfig;
        const datasets = await getBalancedDatasetsByTags(projectId, parsedConfig, confirmed);
        return NextResponse.json(datasets);
      } else {
        // 常规导出模式
        const datasets = await getDatasets(projectId, confirmed);
        return NextResponse.json(datasets);
      }
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error('Failed to get datasets:', String(error));
    return NextResponse.json(
      {
        error: error.message || 'Failed to get datasets'
      },
      { status: 500 }
    );
  }
});
