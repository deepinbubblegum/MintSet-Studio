import { db } from '@/lib/db/index';

// EVAL_STATUS.API_ERROR: the question got no grade, so its score of 0 does not count
const NOT_GRADED = 2;

/**
 * 获取任务的所有评估结果（支持分页和筛选）
 * @param {string} projectId - 项目ID，其他项目的题目不会返回
 * @param {string} taskId - 任务ID
 * @param {Object} options - 查询选项 { page, pageSize, type, isCorrect }
 * @returns {Promise<Object>} - { items: [], total: 0 }
 */
export async function getEvalResultsByTaskId(
  projectId,
  taskId,
  { page = 1, pageSize = 10, type = null, isCorrect = null } = {}
) {
  try {
    const where = { taskId, projectId, evalDataset: { projectId } };

    // 如果指定了题型，添加到查询条件
    if (type) {
      where.evalDataset.questionType = type;
    }

    // 如果指定了正确性筛选
    if (isCorrect !== null) {
      where.isCorrect = isCorrect;
      where.status = { not: NOT_GRADED };
    }

    const [items, total] = await Promise.all([
      db.evalResults.findMany({
        where,
        include: {
          evalDataset: {
            select: {
              id: true,
              question: true,
              questionType: true,
              options: true,
              correctAnswer: true,
              tags: true
            }
          }
        },
        orderBy: { createAt: 'asc' }, // 按创建时间正序，即题目顺序
        skip: (page - 1) * pageSize,
        take: pageSize
      }),
      db.evalResults.count({ where })
    ]);

    return { items, total };
  } catch (error) {
    console.error('Failed to get eval results by task ID:', error);
    throw error;
  }
}

/**
 * 获取任务评估统计
 * @param {string} projectId - 项目ID，其他项目的题目不计入
 * @param {string} taskId - 任务ID
 * @returns {Promise<Object>} - 统计数据
 */
export async function getEvalResultsStats(projectId, taskId) {
  try {
    const results = await db.evalResults.findMany({
      where: { taskId, projectId, evalDataset: { projectId } },
      select: {
        score: true,
        isCorrect: true,
        status: true,
        evalDataset: {
          select: {
            questionType: true
          }
        }
      }
    });

    const totalQuestions = results.length;
    const graded = results.filter(r => r.status !== NOT_GRADED);
    const totalScore = graded.reduce((sum, r) => sum + r.score, 0);
    const correctCount = graded.filter(r => r.isCorrect).length;

    // 按题型统计
    const byType = {};
    graded.forEach(r => {
      const type = r.evalDataset.questionType;
      if (!byType[type]) {
        byType[type] = { total: 0, score: 0, correct: 0 };
      }
      byType[type].total++;
      byType[type].score += r.score;
      if (r.isCorrect) byType[type].correct++;
    });

    return {
      totalQuestions,
      totalScore,
      correctCount,
      gradedCount: graded.length,
      scorePercentage: graded.length > 0 ? (totalScore / graded.length) * 100 : 0,
      accuracyPercentage: graded.length > 0 ? (correctCount / graded.length) * 100 : 0,
      byType
    };
  } catch (error) {
    console.error('Failed to get eval results stats:', error);
    throw error;
  }
}
