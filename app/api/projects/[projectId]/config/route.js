import { NextResponse } from 'next/server';
import { getProjectFor, updateProject, getTaskConfig } from '@/lib/db/projects';
import { pickFields } from '@/lib/util/pick-fields';
import { withAuth } from '@/lib/auth/guard';

// 获取项目配置
export const GET = withAuth({ scope: 'project' }, async (request, { projectId, user }) => {
  try {
    const config = await getProjectFor(projectId, user.id);
    const taskConfig = await getTaskConfig(projectId);
    return NextResponse.json({ ...config, ...taskConfig });
  } catch (error) {
    console.error('获取项目配置失败:', String(error));
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
});

// 更新项目配置
export const PUT = withAuth({ scope: 'project' }, async (request, { projectId, user }) => {
  try {
    const newConfig = await request.json();

    // 只更新 prompts 部分
    const prompts = pickFields(newConfig.prompts, [
      'globalPrompt',
      'questionPrompt',
      'answerPrompt',
      'labelPrompt',
      'domainTreePrompt',
      'cleanPrompt'
    ]);
    await updateProject(projectId, prompts);
    return NextResponse.json(await getProjectFor(projectId, user.id));
  } catch (error) {
    console.error('更新项目配置失败:', String(error));
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
});
