import { NextResponse } from 'next/server';
import { splitProjectFile, getProjectTocs } from '@/lib/file/text-splitter';
import { getProject } from '@/lib/db/projects';
import { getTags } from '@/lib/db/tags';
import { chunkPreview, getChunkByProjectId } from '@/lib/db/chunks';
import { handleDomainTree } from '@/lib/util/domain-tree';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { loadModel } from '@/lib/services/model-access';
import { projectFile } from '@/lib/util/project-file';

// 处理文本分割请求
export const POST = withAuth(
  { scope: 'project', ids: { body: { 'fileNames[].fileId': 'uploadFiles' } } },
  async (request, { params, user }) => {
    try {
      const { projectId } = params;

      // 获取请求体
      const { fileNames, language, domainTreeAction = 'rebuild', modelConfigId } = await request.json();

      if (!Array.isArray(fileNames) || !fileNames.every(file => file?.fileId)) {
        return NextResponse.json({ error: 'Files with an id are required' }, { status: 400 });
      }
      // All of them first, so that a refused name leaves nothing half done
      for (const { fileName } of fileNames) await projectFile(projectId, 'files', fileName);

      // Without a key, people can still split files and leave the domain tree as it is
      const model = domainTreeAction !== 'keep' && (await loadModel({ projectId, userId: user.id, modelConfigId }));

      const project = await getProject(projectId);

      let result = {
        totalChunks: 0,
        chunks: [],
        toc: ''
      };
      for (let i = 0; i < fileNames.length; i++) {
        const fileName = fileNames[i];
        // 分割文本
        const { toc, chunks, totalChunks } = await splitProjectFile(projectId, fileName);
        result.toc += toc;
        result.chunks.push(...chunks);
        result.totalChunks += totalChunks;
        console.log(projectId, fileName, `Text split completed, ${domainTreeAction} domain tree`);
      }

      // 调用领域树处理模块
      const tags = await handleDomainTree({
        projectId,
        action: domainTreeAction,
        newToc: result.toc,
        model,
        language,
        fileNames,
        project
      });

      if (!tags && domainTreeAction !== 'keep') {
        return NextResponse.json(
          { error: 'AI analysis failed, please check model configuration, delete file and retry!' },
          { status: 400 }
        );
      }

      return NextResponse.json({ ...result, tags });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      console.error('Text split error:', String(error));
      return NextResponse.json({ error: error.message || 'Text split failed' }, { status: 500 });
    }
  }
);

// 获取项目中的所有文本块
export const GET = withAuth({ scope: 'project' }, async (request, { params }) => {
  try {
    const { projectId } = params;
    const { searchParams } = new URL(request.url);
    const filter = searchParams.get('filter');
    // 验证项目ID
    if (!projectId) {
      return NextResponse.json({ error: 'The project ID cannot be empty' }, { status: 400 });
    }

    let chunks = await getChunkByProjectId(projectId, filter);
    const keyword = searchParams.get('keyword')?.toLowerCase();
    if (keyword) chunks = chunks.filter(({ content }) => content.toLowerCase().includes(keyword));
    // All the texts of a big project are many megabytes
    if (!searchParams.has('full')) chunks = chunks.map(chunkPreview);

    return NextResponse.json({ chunks, toc: await getProjectTocs(projectId), tags: await getTags(projectId) });
  } catch (error) {
    console.error('Failed to get text chunks:', String(error));
    return NextResponse.json({ error: error.message || 'Failed to get text chunks' }, { status: 500 });
  }
});
