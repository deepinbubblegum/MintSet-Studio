/** How the lists are sorted: newest first. Rows of one import have the same time, so their ids decide */
export const NEWEST_FIRST = [{ createAt: 'desc' }, { id: 'desc' }];

/**
 * The row before ("prev") or after ("next") a row in such a list, or null at its end
 * @param {object} model - 例如 db.datasets
 * @param {object} where - 列表的筛选条件
 * @param {{createAt: Date, id: string}} current - 当前行
 * @param {string} operateType - 'prev' | 'next'
 */
export function findNeighbour(model, where, { createAt, id }, operateType) {
  const [side, order] = operateType === 'prev' ? ['gt', 'asc'] : ['lt', 'desc'];
  return model.findFirst({
    where: { AND: [where, { OR: [{ createAt: { [side]: createAt } }, { createAt, id: { [side]: id } }] }] },
    orderBy: [{ createAt: order }, { id: order }]
  });
}
