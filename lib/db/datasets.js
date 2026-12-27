import { db } from '@/lib/db/index';
import { findNeighbour, NEWEST_FIRST } from '@/lib/db/neighbour';
import { parseObject } from '@/lib/util/parse-object';

/**
 * 数据集页面的筛选条件，列表、全选和上一条/下一条共用
 * @param {string} projectId 项目ID
 * @param {object} filters
 * @param {boolean} filters.confirmed
 * @param {string} filters.input 搜索关键词
 * @param {string} filters.field 搜索字段，可选值：question, answer, cot, questionLabel
 * @param {string} filters.hasCot 思维链筛选，可选值：all, yes, no
 * @param {string} filters.isDistill 蒸馏数据集筛选，可选值：all, yes, no
 * @param {string} filters.scoreRange 评分范围，例如 "1-3"
 * @param {string} filters.customTag 自定义标签
 * @param {string} filters.noteKeyword 备注关键词
 * @param {string} filters.chunkName 文本块名称
 * @param {string} filters.aiReview the verdict of the autopilot: passed, rejected, none
 */
function datasetFilter(projectId, filters) {
  const { confirmed, input, hasCot, isDistill, scoreRange, customTag, noteKeyword, chunkName, aiReview } = filters;
  const field = filters.field || 'question';
  const [minScore, maxScore] = (scoreRange || '').split('-').map(Number);
  // 同一字段可能有多个条件，因此逐条列出
  return {
    projectId,
    AND: [
      confirmed !== undefined && { confirmed },
      input && ['question', 'answer', 'cot', 'questionLabel'].includes(field) && { [field]: { contains: input } },
      hasCot === 'yes' && { cot: { not: '' } },
      hasCot === 'no' && { cot: '' },
      isDistill === 'yes' && { chunkName: 'Distilled Content' },
      isDistill === 'no' && { chunkName: { not: 'Distilled Content' } },
      scoreRange && minScore >= 0 && maxScore >= 0 && { score: { gte: minScore, lte: maxScore } },
      // Stored as a JSON list: with its quotes, "law" is not found in "lawyer"
      customTag && { tags: { contains: JSON.stringify(customTag) } },
      noteKeyword && { note: { contains: noteKeyword } },
      chunkName && { chunkName: { contains: chunkName } },
      // The same as in the lists of the autopilot: selecting all to delete it must not take what a person confirmed
      ['passed', 'rejected'].includes(aiReview) && VIEWS[aiReview],
      aiReview === 'none' && VIEWS.unreviewed
    ].filter(Boolean)
  };
}

/**
 * Which datasets an export takes. What the autopilot rejected is left out, unless a person confirmed it
 * @param {string} [status] ready (confirmed, or passed by the autopilot), confirmed, unconfirmed; all with anything else
 */
function exportFilter(status) {
  if (status === 'ready') return { OR: [{ confirmed: true }, { aiReview: 'passed' }] };
  if (status === 'confirmed') return { confirmed: true };
  if (status === 'unconfirmed') return { confirmed: false, aiReview: { not: 'rejected' } };
  return { OR: [{ confirmed: true }, { aiReview: { not: 'rejected' } }] };
}

/** The lists on the page of the autopilot. A dataset that a person confirmed needs no verdict any more */
const VIEWS = {
  passed: { aiReview: 'passed' },
  // Only then the earlier answer is kept. Inside a text, the quotes would have a backslash before them
  fixed: { aiReview: 'passed', aiReviewData: { contains: '"original":' } },
  rejected: { aiReview: 'rejected', confirmed: false },
  unreviewed: { aiReview: '', confirmed: false }
};
export const AUTOPILOT_VIEWS = Object.keys(VIEWS);

/**
 * @param {string} projectId
 * @returns {Promise<object>} how many datasets are in each view, and confirmed, confirmedFixed, ready (for an export)
 * and total
 */
export async function getAutopilotCounts(projectId) {
  const confirmed = { confirmed: true };
  const wanted = {
    ...VIEWS,
    confirmed,
    confirmedFixed: { ...VIEWS.fixed, ...confirmed },
    ready: exportFilter('ready'),
    total: {}
  };
  const counts = await Promise.all(
    Object.entries(wanted).map(async ([name, where]) => [
      name,
      await db.datasets.count({ where: { projectId, ...where } })
    ])
  );
  return Object.fromEntries(counts);
}

/**
 * @param {string} projectId
 * @param {string} view one of AUTOPILOT_VIEWS
 * @param {number} page from 1
 * @param {number} pageSize
 */
export async function getAutopilotItems(projectId, view, page, pageSize) {
  const where = { projectId, ...VIEWS[view] };
  const [rows, total] = await Promise.all([
    db.datasets.findMany({
      where,
      select: { id: true, question: true, answer: true, cot: true, confirmed: true, aiReviewData: true },
      orderBy: NEWEST_FIRST,
      skip: (page - 1) * pageSize,
      take: pageSize
    }),
    db.datasets.count({ where })
  ]);
  const items = rows.map(({ aiReviewData, ...row }) => {
    const { reason = '', judges = [], original = null } = parseObject(aiReviewData);
    return { ...row, reason, judges, original };
  });
  return { items, total };
}

/**
 * 获取数据集列表(根据项目ID)，筛选条件见 datasetFilter
 */
export async function getDatasetsByPagination(projectId, page = 1, size = 10, filters = {}) {
  try {
    const whereClause = datasetFilter(projectId, filters);

    const [data, total, confirmedCount] = await Promise.all([
      db.datasets.findMany({
        where: whereClause,
        orderBy: NEWEST_FIRST,
        skip: (page - 1) * size,
        take: size
      }),
      db.datasets.count({
        where: whereClause
      }),
      db.datasets.count({
        where: { ...whereClause, confirmed: true }
      })
    ]);

    return { data, total, confirmedCount };
  } catch (error) {
    console.error('Failed to get datasets by pagination in database');
    throw error;
  }
}

/**
 * The datasets for an export
 * @param {string} projectId
 * @param {string} [status] see exportFilter
 * @param {boolean} [onlyPairs] only those with an earlier answer, which is in aiReviewData
 */
export async function getDatasets(projectId, status, onlyPairs = false) {
  try {
    const whereClause = { projectId, AND: [exportFilter(status), onlyPairs ? VIEWS.fixed : {}] };
    return await db.datasets.findMany({
      where: whereClause,
      select: {
        question: true,
        answer: true,
        cot: true,
        questionLabel: true,
        chunkName: true,
        chunkContent: true,
        aiReviewData: onlyPairs
      },
      orderBy: {
        createAt: 'desc'
      }
    });
  } catch (error) {
    console.error('Failed to get datasets in database');
    throw error;
  }
}

/**
 * 分批获取数据集（用于大数据量导出）
 * @param {string} projectId 项目ID
 * @param {string} [status] 见 exportFilter
 * @param {{createAt: Date, id: string}} [after] 上一批的最后一条；按偏移量翻页会在数据增删时重复或遗漏
 * @param {number} batchSize 批次大小
 * @param {boolean} [onlyPairs] 见 getDatasets
 * @returns {Promise<Array>} 数据集列表
 */
export async function getDatasetsBatch(projectId, status, after, batchSize = 1000, onlyPairs = false) {
  try {
    const whereClause = {
      projectId,
      // Both have an OR
      AND: [exportFilter(status), onlyPairs ? VIEWS.fixed : {}],
      ...(after && {
        OR: [{ createAt: { lt: after.createAt } }, { createAt: after.createAt, id: { lt: after.id } }]
      })
    };
    return await db.datasets.findMany({
      where: whereClause,
      select: {
        question: true,
        answer: true,
        cot: true,
        questionLabel: true,
        chunkName: true,
        chunkContent: true,
        id: true,
        createAt: true,
        aiReviewData: onlyPairs
      },
      orderBy: [{ createAt: 'desc' }, { id: 'desc' }],
      take: batchSize
    });
  } catch (error) {
    console.error('Failed to get datasets batch in database');
    throw error;
  }
}

export async function getDatasetsIds(projectId, filters = {}) {
  try {
    const whereClause = datasetFilter(projectId, filters);
    return await db.datasets.findMany({
      where: whereClause,
      select: {
        id: true
      },
      orderBy: {
        createAt: 'desc'
      }
    });
  } catch (error) {
    console.error('Failed to get datasets ids in database');
    throw error;
  }
}

/**
 * 获取数据集详情
 * @param id 数据集id
 */
export async function getDatasetsById(id) {
  try {
    return await db.datasets.findUnique({
      where: { id }
    });
  } catch (error) {
    console.error('Failed to get datasets by id in database');
    throw error;
  }
}

/**
 * 更新数据集的评分、标签、备注
 * @param {string} id 数据集ID
 * @param {number} score 评分 (0-5)
 * @param {Array} tags 标签数组
 * @param {string} note 备注
 */
export async function updateDatasetMetadata(id, { score, tags, note }) {
  try {
    const updateData = {};

    if (score !== undefined) {
      updateData.score = score;
    }

    if (tags !== undefined) {
      updateData.tags = JSON.stringify(tags);
    }

    if (note !== undefined) {
      updateData.note = note;
    }

    return await db.datasets.update({
      where: { id },
      data: updateData
    });
  } catch (error) {
    console.error('Failed to update dataset metadata in database');
    throw error;
  }
}

/**
 * 获取项目中所有使用过的自定义标签
 * @param {string} projectId 项目ID
 */
export async function getUsedCustomTags(projectId) {
  try {
    const datasets = await db.datasets.findMany({
      where: {
        projectId,
        tags: { not: '' }
      },
      select: { tags: true }
    });

    const allTags = new Set();

    datasets.forEach(dataset => {
      try {
        const tags = JSON.parse(dataset.tags || '[]');
        tags.forEach(tag => allTags.add(tag));
      } catch (e) {
        // 忽略解析错误
      }
    });

    return Array.from(allTags).sort();
  } catch (error) {
    console.error('Failed to get used custom tags in database');
    throw error;
  }
}

/**
 * 保存数据集列表
 * @param dataset
 */
export async function createDataset(dataset) {
  try {
    return await db.datasets.create({
      data: dataset
    });
  } catch (error) {
    console.error('Failed to save datasets in database');
    throw error;
  }
}

/** What a dataset has before the autopilot judged it. A verdict belongs to the texts that were judged */
const NOT_REVIEWED = { aiReview: '', aiReviewData: '' };

/** Saves what a person changed */
export async function updateDataset(dataset) {
  try {
    const { id } = dataset;
    const texts = ['question', 'answer', 'cot'].filter(name => dataset[name] !== undefined);
    const changed = { id, OR: texts.map(name => ({ [name]: { not: dataset[name] } })) };
    const [, saved] = await db.$transaction([
      db.datasets.updateMany({ where: changed, data: NOT_REVIEWED }),
      db.datasets.update({ where: { id }, data: dataset })
    ]);
    return saved;
  } catch (error) {
    console.error('Failed to update datasets in database');
    throw error;
  }
}

/**
 * Saves what the AI made of a dataset, unless somebody changed the texts that it was given meanwhile.
 * Takes the verdict of the autopilot away, unless data has a new one
 * @param {{ id: string, answer?: string, cot?: string }} given the texts that the AI was given
 * @param {{ answer?: string, cot?: string }} data
 * @returns {Promise<boolean>} whether it was saved
 */
export async function updateUnchangedDataset(given, data) {
  const { count } = await db.datasets.updateMany({ where: given, data: { ...NOT_REVIEWED, ...data } });
  return count > 0;
}

export async function deleteDataset(datasetId) {
  try {
    // 先获取要删除的数据集信息，以获取 questionId
    const dataset = await db.datasets.findUnique({
      where: { id: datasetId }
    });

    if (!dataset) {
      throw new Error('Dataset not found');
    }

    // 删除数据集
    const deletedDataset = await db.datasets.delete({
      where: { id: datasetId }
    });

    // 检查该问题是否还有其他数据集
    const remainingDatasets = await db.datasets.count({
      where: {
        projectId: dataset.projectId,
        questionId: dataset.questionId
      }
    });

    // 如果没有其他数据集，将问题的 answered 状态改为 false
    // 问题可能不存在（本地导入的数据集可能使用随机ID，对应的问题可能已被删除），也可能属于其他项目
    if (remainingDatasets === 0) {
      await db.questions.updateMany({
        where: { id: dataset.questionId, projectId: dataset.projectId },
        data: { answered: false }
      });
    }

    return deletedDataset;
  } catch (error) {
    console.error('Failed to delete datasets in database');
    throw error;
  }
}

/**
 * 更新数据集的AI评估结果
 * @param {string} datasetId 数据集ID
 * @param {number} score 评估分数 (0-5)
 * @param {string} aiEvaluation AI评估结论
 */
export async function updateDatasetEvaluation(datasetId, score, aiEvaluation, onlyUnscored) {
  try {
    return await db.datasets.updateMany({
      where: { id: datasetId, ...(onlyUnscored && { score: 0 }) },
      data: {
        score,
        aiEvaluation,
        updateAt: new Date()
      }
    });
  } catch (error) {
    console.error('Failed to update dataset evaluation in database');
    throw error;
  }
}

export async function getDatasetsCounts(projectId) {
  try {
    const [total, confirmedCount] = await Promise.all([
      db.datasets.count({
        where: { projectId }
      }),
      db.datasets.count({
        where: { projectId, confirmed: true }
      })
    ]);

    return { total, confirmedCount };
  } catch (error) {
    console.error('Failed to delete datasets in database');
    throw error;
  }
}

export async function getNavigationItems(projectId, datasetId, operateType, filters = {}) {
  const currentItem = await db.datasets.findUnique({
    where: { id: datasetId }
  });
  if (!currentItem) {
    throw new Error('Current record does not exist');
  }

  return await findNeighbour(db.datasets, datasetFilter(projectId, filters), currentItem, operateType);
}

/**
 * 获取按标签平衡的数据集 ID（用于大数据量导出，之后按 ID 分批读取）
 * @param {string} projectId 项目ID
 * @param {Array} balanceConfig 平衡配置 [{tagLabel, maxCount}]
 * @param {string} [status] 见 exportFilter
 * @returns {Promise<Array<string>>} 数据集 ID，最新的在前
 */
export async function getBalancedDatasetIds(projectId, balanceConfig, status) {
  try {
    const allResults = [];

    for (const config of balanceConfig) {
      const { tagLabel, maxCount } = config;
      // 规范化 maxCount，防止传入字符串或非法值导致引擎异常
      const count = Number.isFinite(maxCount) ? maxCount : parseInt(maxCount) || 0;
      if (count <= 0) continue;

      // 获取该标签下的数据集ID
      const tagDatasets = await db.datasets.findMany({
        where: {
          projectId,
          questionLabel: tagLabel,
          ...exportFilter(status)
        },
        select: {
          id: true,
          createAt: true
        },
        orderBy: {
          createAt: 'desc'
        },
        take: count
      });

      allResults.push(...tagDatasets);
    }

    return allResults.sort((a, b) => b.createAt - a.createAt).map(({ id }) => id);
  } catch (error) {
    console.error('Failed to get balanced dataset ids by tags in database');
    throw error;
  }
}

/**
 * 获取标签的统计信息（包含数据集数量）
 * @param {string} projectId 项目ID
 * @param {string} [status] 见 exportFilter
 * @returns {Promise<Array>} 标签统计信息
 */
export async function getTagsWithDatasetCounts(projectId, status) {
  try {
    // 获取所有标签的数据集统计
    const tagCounts = await db.datasets.groupBy({
      by: ['questionLabel'],
      where: {
        projectId,
        ...exportFilter(status)
      },
      _count: {
        id: true
      }
    });

    // 转换为更友好的格式
    return tagCounts.map(item => ({
      tagLabel: item.questionLabel,
      datasetCount: item._count.id
    }));
  } catch (error) {
    console.error('Failed to get tags with dataset counts in database');
    throw error;
  }
}

/**
 * 根据数据集 ID 列表分批获取数据集
 * @param {string} projectId 项目 ID
 * @param {Array<string>} datasetIds 数据集 ID 列表
 * @param {number} offset 偏移量
 * @param {number} batchSize 批次大小
 * @returns {Promise<Array>} 批次数据集列表
 */
export async function getDatasetsByIdsBatch(projectId, datasetIds, offset = 0, batchSize = 1000) {
  try {
    if (!datasetIds || datasetIds.length === 0) {
      return [];
    }

    // 分批获取数据，例如从 offset 开始取 batchSize 条
    const batchIds = datasetIds.slice(offset, offset + batchSize);

    return await db.datasets.findMany({
      where: {
        projectId,
        id: { in: batchIds }
      },
      orderBy: {
        createAt: 'desc'
      }
    });
  } catch (error) {
    console.error('Failed to get datasets by ids batch in database');
    throw error;
  }
}
