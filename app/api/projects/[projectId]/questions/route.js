import { NextResponse } from 'next/server';
import {
  getAllQuestionsByProjectId,
  getQuestions,
  getQuestionsIds,
  saveQuestions,
  updateQuestion
} from '@/lib/db/questions';
import { getImageById, getImageChunk } from '@/lib/db/images';
import { withAuth } from '@/lib/auth/guard';
import { pickFields } from '@/lib/util/pick-fields';

// 获取项目的所有问题
export const GET = withAuth({ scope: 'project' }, async (request, { params }) => {
  try {
    const { projectId } = params;
    // 验证项目ID
    if (!projectId) {
      return NextResponse.json({ error: 'Missing project ID' }, { status: 400 });
    }
    const { searchParams } = new URL(request.url);
    let status = searchParams.get('status');
    let answered = undefined;
    if (status === 'answered') answered = true;
    if (status === 'unanswered') answered = false;
    const chunkName = searchParams.get('chunkName');
    const sourceType = searchParams.get('sourceType') || 'all'; // 'all', 'text', 'image'
    const searchMatchMode = searchParams.get('searchMatchMode') || 'match'; // 'match', 'notMatch'
    let selectedAll = searchParams.get('selectedAll');
    if (selectedAll) {
      let data = await getQuestionsIds(
        projectId,
        answered,
        searchParams.get('input'),
        chunkName,
        sourceType,
        searchMatchMode
      );
      return NextResponse.json(data);
    }
    let all = searchParams.get('all');
    if (all) {
      let data = await getAllQuestionsByProjectId(projectId);
      return NextResponse.json(data);
    }
    // 获取问题列表
    const questions = await getQuestions(
      projectId,
      parseInt(searchParams.get('page')),
      parseInt(searchParams.get('size')),
      answered,
      searchParams.get('input'),
      chunkName,
      sourceType,
      searchMatchMode
    );

    return NextResponse.json(questions);
  } catch (error) {
    console.error('Failed to get questions:', String(error));
    return NextResponse.json({ error: error.message || 'Failed to get questions' }, { status: 500 });
  }
});

// 新增问题
export const POST = withAuth(
  { scope: 'project', ids: { body: { chunkId: 'chunks', imageId: 'images' } } },
  async (request, { params }) => {
    try {
      const { projectId } = params;
      const { question, chunkId, label, imageId } = await request.json();

      // 验证必要参数
      if (!projectId || !question || (!chunkId && !imageId)) {
        return NextResponse.json({ error: 'Missing necessary parameters' }, { status: 400 });
      }

      const newQuestion = { question, chunkId, label, imageId };
      if (imageId) {
        newQuestion.imageName = (await getImageById(imageId))?.imageName;
      }
      if (!chunkId) {
        newQuestion.chunkId = (await getImageChunk(projectId)).id;
        newQuestion.label = 'image';
      }

      // 添加新问题
      let questions = [newQuestion];
      // 保存更新后的数据
      let data = await saveQuestions(projectId, questions);

      // 返回成功响应
      return NextResponse.json(data);
    } catch (error) {
      console.error('Failed to create question:', String(error));
      return NextResponse.json({ error: error.message || 'Failed to create question' }, { status: 500 });
    }
  }
);

// 更新问题
export const PUT = withAuth(
  { scope: 'project', ids: { body: { id: 'questions', chunkId: 'chunks', imageId: 'images' } } },
  async request => {
    try {
      const body = await request.json();
      const question = pickFields(body, ['id', 'question', 'chunkId', 'label', 'imageId']);
      if (!question.id) {
        return NextResponse.json({ error: 'Question ID is required' }, { status: 400 });
      }
      if (question.imageId) {
        question.imageName = (await getImageById(question.imageId))?.imageName;
      }
      // 保存更新后的数据
      let data = await updateQuestion(question);
      // 返回更新后的问题数据
      return NextResponse.json(data);
    } catch (error) {
      console.error('更新问题失败:', String(error));
      return NextResponse.json({ error: error.message || '更新问题失败' }, { status: 500 });
    }
  }
);
