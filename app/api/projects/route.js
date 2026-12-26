import { createProject, getProjects, isExistByName } from '@/lib/db/projects';
import { getOwnModelConfigs } from '@/lib/db/model-config';
import { getProjectAccess } from '@/lib/auth/access';
import { HttpError, withAuth } from '@/lib/auth/guard';

export const POST = withAuth({ scope: 'user' }, async (request, { user }) => {
  try {
    const projectData = await request.json();
    if (!projectData.name) {
      return Response.json({ error: 'Project name is required' }, { status: 400 });
    }

    if (await isExistByName(projectData.name, user.id)) {
      return Response.json({ error: 'Project name already exists' }, { status: 400 });
    }
    const { reuseConfigFrom } = projectData;
    let modelConfigs = [];
    if (reuseConfigFrom) {
      if (!(await getProjectAccess(user.id, reuseConfigFrom))) throw new HttpError(404, 'Not found');
      // Only one's own models: the others hold the keys of other people
      modelConfigs = (await getOwnModelConfigs(reuseConfigFrom, user.id)).map(
        ({ id, projectId, createAt, updateAt, ...modelConfig }) => modelConfig
      );
    }
    const newProject = await createProject(projectData, user.id, modelConfigs);
    return Response.json(newProject, { status: 201 });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error('Failed to create project:', String(error));
    return Response.json({ error: String(error) }, { status: 500 });
  }
});

export const GET = withAuth({ scope: 'user' }, async (request, { user }) => {
  try {
    const projects = await getProjects(user.id);
    return Response.json(projects);
  } catch (error) {
    console.error('Failed to get project list:', String(error));
    return Response.json({ error: String(error) }, { status: 500 });
  }
});
