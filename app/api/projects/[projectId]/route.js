// 获取项目详情
import { deleteProject, getProjectFor, updateProject, getTaskConfig } from '@/lib/db/projects';
import { pickFields } from '@/lib/util/pick-fields';
import { withAuth } from '@/lib/auth/guard';

export const GET = withAuth({ scope: 'project' }, async (request, { projectId, user }) => {
  try {
    const project = await getProjectFor(projectId, user.id);
    const taskConfig = await getTaskConfig(projectId);
    if (!project) {
      return Response.json({ error: '项目不存在' }, { status: 404 });
    }
    return Response.json({ ...project, taskConfig });
  } catch (error) {
    console.error('获取项目详情出错:', String(error));
    return Response.json({ error: String(error) }, { status: 500 });
  }
});

// 更新项目
export const PUT = withAuth(
  { scope: 'project', ids: { body: { defaultModelConfigId: 'modelConfig' } } },
  async (request, { projectId, user }) => {
    try {
      const projectData = await request.json();

      const hasNameField = Object.prototype.hasOwnProperty.call(projectData, 'name');
      const hasDefaultModelField = Object.prototype.hasOwnProperty.call(projectData, 'defaultModelConfigId');

      // 至少允许更新名称或默认模型（defaultModelConfigId 可显式为 null）
      if (!hasNameField && !hasDefaultModelField) {
        return Response.json({ error: '项目名称不能为空' }, { status: 400 });
      }

      if (hasNameField && !projectData.name && !hasDefaultModelField) {
        return Response.json({ error: '项目名称不能为空' }, { status: 400 });
      }

      const fields = pickFields(projectData, ['name', 'description']);
      if (hasDefaultModelField) {
        // Everybody chooses a default model of their own
        const where = { projectId_userId: { projectId, userId: user.id } };
        const data = { defaultModelConfigId: projectData.defaultModelConfigId || null };
        fields.ProjectMembers = { update: { where, data } };
      }
      await updateProject(projectId, fields);

      return Response.json(await getProjectFor(projectId, user.id));
    } catch (error) {
      console.error('更新项目出错:', String(error));
      return Response.json({ error: String(error) }, { status: 500 });
    }
  }
);

// 删除项目
export const DELETE = withAuth({ scope: 'owner' }, async (request, { params }) => {
  try {
    const { projectId } = params;
    const success = await deleteProject(projectId);

    if (!success) {
      return Response.json({ error: '项目不存在' }, { status: 404 });
    }

    return Response.json({ success: true });
  } catch (error) {
    console.error('删除项目出错:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});
