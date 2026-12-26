import { NextResponse } from 'next/server';
import { getAllDatasetConversations } from '@/lib/db/dataset-conversations';
import { readConversationTags } from '@/lib/util/conversation-tags';
import { withAuth } from '@/lib/auth/guard';

/**
 * 获取项目中多轮对话数据集的所有标签
 */
export const GET = withAuth({ scope: 'project' }, async (request, { params }) => {
  try {
    const { projectId } = params;

    if (!projectId) {
      return NextResponse.json({ error: '项目ID不能为空' }, { status: 400 });
    }

    // 获取项目所有对话数据集
    const conversations = await getAllDatasetConversations(projectId);

    // 提取所有标签
    const allTags = new Set(conversations.flatMap(({ tags }) => readConversationTags(tags)));

    return NextResponse.json({
      success: true,
      tags: Array.from(allTags).sort()
    });
  } catch (error) {
    console.error('获取对话标签失败:', error);
    return NextResponse.json(
      {
        success: false,
        message: error.message
      },
      { status: 500 }
    );
  }
});
