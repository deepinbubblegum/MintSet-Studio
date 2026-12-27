import { NextResponse } from 'next/server';
import {
  deleteDataset,
  getDatasetsByPagination,
  getDatasetsIds,
  getDatasetsById,
  updateDataset,
  updateUnchangedDataset
} from '@/lib/db/datasets';
import datasetService from '@/lib/services/datasets';
import { withAuth } from '@/lib/auth/guard';

// 优化思维链函数已移至服务层

/**
 * 生成数据集（为单个问题生成答案）
 */
export const POST = withAuth(
  { scope: 'project', model: true, ids: { body: { questionId: 'questions' } } },
  async (request, { params, model }) => {
    try {
      const { projectId } = params;
      const { questionId, language } = await request.json();

      if (!questionId) {
        return NextResponse.json({ error: '缺少必要参数' }, { status: 400 });
      }

      // 使用数据集生成服务
      const result = await datasetService.generateDatasetForQuestion(projectId, questionId, {
        model,
        language
      });

      return NextResponse.json(result);
    } catch (error) {
      console.error('Failed to generate dataset:', String(error));
      return NextResponse.json(
        {
          error: error.message || 'Failed to generate dataset'
        },
        { status: 500 }
      );
    }
  }
);

/**
 * 获取项目的所有数据集
 */
export const GET = withAuth({ scope: 'project' }, async (request, { params }) => {
  try {
    const { projectId } = params;
    const { searchParams } = new URL(request.url);
    // 验证项目ID
    if (!projectId) {
      return NextResponse.json({ error: '项目ID不能为空' }, { status: 400 });
    }
    const page = parseInt(searchParams.get('page')) || 1;
    const size = parseInt(searchParams.get('size')) || 10;
    const filters = {
      confirmed: { confirmed: true, unconfirmed: false }[searchParams.get('status')],
      input: searchParams.get('input'),
      field: searchParams.get('field'),
      hasCot: searchParams.get('hasCot'),
      isDistill: searchParams.get('isDistill'),
      scoreRange: searchParams.get('scoreRange'),
      customTag: searchParams.get('customTag'),
      noteKeyword: searchParams.get('noteKeyword'),
      chunkName: searchParams.get('chunkName'),
      aiReview: searchParams.get('aiReview')
    };

    let selectedAll = searchParams.get('selectedAll');

    if (selectedAll) {
      let data = await getDatasetsIds(projectId, filters);
      return NextResponse.json(data);
    }

    // 获取数据集
    const datasets = await getDatasetsByPagination(projectId, page, size, filters);

    return NextResponse.json(datasets);
  } catch (error) {
    console.error('获取数据集失败:', String(error));
    return NextResponse.json(
      {
        error: error.message || '获取数据集失败'
      },
      { status: 500 }
    );
  }
});

/**
 * 删除数据集
 */
export const DELETE = withAuth({ scope: 'project', ids: { query: { id: 'datasets' } } }, async request => {
  try {
    const { searchParams } = new URL(request.url);
    const datasetId = searchParams.get('id');
    if (!datasetId) {
      return NextResponse.json(
        {
          error: 'Dataset ID cannot be empty'
        },
        { status: 400 }
      );
    }

    await deleteDataset(datasetId);

    return NextResponse.json({
      success: true,
      message: 'Dataset deleted successfully'
    });
  } catch (error) {
    console.error('Failed to delete dataset:', error);
    return NextResponse.json(
      {
        error: error.message || 'Failed to delete dataset'
      },
      { status: 500 }
    );
  }
});

/**
 * 编辑数据集
 */
export const PATCH = withAuth({ scope: 'project', ids: { query: { id: 'datasets' } } }, async request => {
  try {
    const { searchParams } = new URL(request.url);
    const datasetId = searchParams.get('id');
    const { answer, cot, question, confirmed, shown } = await request.json();
    if (!datasetId) {
      return NextResponse.json(
        {
          error: 'Dataset ID cannot be empty'
        },
        { status: 400 }
      );
    }
    // 获取所有数据集
    let dataset = await getDatasetsById(datasetId);
    if (!dataset) {
      return NextResponse.json(
        {
          error: 'Dataset does not exist'
        },
        { status: 404 }
      );
    }
    // What the person saw when they confirmed. The autopilot may have rewritten it since
    if (shown) {
      const { question, answer, cot, aiReview, aiReviewData } = dataset;
      const isSame = shown.question === question && shown.answer === answer && shown.cot === cot;
      const given = { id: datasetId, question, answer, cot };
      if (!isSame || !(await updateUnchangedDataset(given, { confirmed, aiReview, aiReviewData })))
        return NextResponse.json({ error: 'The dataset was changed meanwhile' }, { status: 409 });
      return NextResponse.json({ success: true });
    }
    // 保存更新后的数据集列表，undefined 的字段不会更新
    await updateDataset({
      id: datasetId,
      confirmed,
      answer: answer || undefined,
      cot: cot ?? undefined, // 可以清空,
      question: question || undefined
    });

    return NextResponse.json({
      success: true,
      message: 'Dataset updated successfully',
      dataset: dataset
    });
  } catch (error) {
    console.error('Failed to update dataset:', String(error));
    return NextResponse.json(
      {
        error: error.message || 'Failed to update dataset'
      },
      { status: 500 }
    );
  }
});
