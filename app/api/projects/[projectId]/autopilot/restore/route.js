import { NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth/guard';
import { getDatasetsById, updateUnchangedDataset } from '@/lib/db/datasets';
import { parseObject } from '@/lib/util/parse-object';

/** Gives a dataset the answer back that it had before the autopilot corrected it. It is not judged any more then */
export const POST = withAuth({ scope: 'project', ids: { body: { datasetId: 'datasets' } } }, async request => {
  const { datasetId } = await request.json();
  if (!datasetId) return NextResponse.json({ error: 'Dataset ID cannot be empty' }, { status: 400 });
  const dataset = await getDatasetsById(datasetId);
  const { original } = parseObject(dataset?.aiReviewData);
  const isSaved =
    original &&
    (await updateUnchangedDataset(
      { id: datasetId, aiReviewData: dataset.aiReviewData },
      { answer: original.answer, cot: original.cot }
    ));
  if (!isSaved) return NextResponse.json({ error: 'There is no earlier answer any more' }, { status: 409 });
  return NextResponse.json({ success: true });
});
