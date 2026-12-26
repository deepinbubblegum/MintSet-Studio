/**
 * 单个多轮对话数据集操作API
 */

import { NextResponse } from 'next/server';
import {
  getDatasetConversationById,
  updateDatasetConversation,
  deleteDatasetConversation,
  getConversationNavigationItems
} from '@/lib/db/dataset-conversations';
import { withAuth } from '@/lib/auth/guard';
import { pickFields } from '@/lib/util/pick-fields';

/**
 * 获取单个多轮对话数据集详情
 */
export const GET = withAuth(
  { scope: 'project', ids: { params: { conversationId: 'datasetConversations' } } },
  async (request, { params }) => {
    try {
      const { projectId, conversationId } = params;
      const { searchParams } = new URL(request.url);
      const operateType = searchParams.get('operateType');

      // 如果是导航操作，返回导航项
      if (operateType !== null) {
        const data = await getConversationNavigationItems(projectId, conversationId, operateType);
        return NextResponse.json(data);
      }

      const conversation = await getDatasetConversationById(conversationId);

      if (!conversation) {
        return NextResponse.json(
          {
            success: false,
            message: '对话数据集不存在'
          },
          { status: 404 }
        );
      }

      if (conversation.projectId !== projectId) {
        return NextResponse.json(
          {
            success: false,
            message: '对话数据集不属于指定项目'
          },
          { status: 403 }
        );
      }

      return NextResponse.json(conversation);
    } catch (error) {
      console.error('获取多轮对话数据集详情失败:', error);
      return NextResponse.json(
        {
          success: false,
          message: error.message
        },
        { status: 500 }
      );
    }
  }
);

/**
 * 更新多轮对话数据集
 */
export const PUT = withAuth(
  { scope: 'project', ids: { params: { conversationId: 'datasetConversations' } } },
  async (request, { params }) => {
    try {
      const { projectId, conversationId } = params;
      const body = await request.json();

      // 验证对话数据集是否存在且属于项目
      const conversation = await getDatasetConversationById(conversationId);

      if (!conversation) {
        return NextResponse.json(
          {
            success: false,
            message: '对话数据集不存在'
          },
          { status: 404 }
        );
      }

      if (conversation.projectId !== projectId) {
        return NextResponse.json(
          {
            success: false,
            message: '对话数据集不属于指定项目'
          },
          { status: 403 }
        );
      }

      // 只允许更新特定字段
      const { messages, ...updateData } = pickFields(body, [
        'score',
        'tags',
        'note',
        'confirmed',
        'aiEvaluation',
        'messages'
      ]);
      if (messages !== undefined) {
        // 将messages数组转换为rawMessages字符串存储
        if (!Array.isArray(messages)) {
          return NextResponse.json({ success: false, message: 'messages must be an array' }, { status: 400 });
        }
        updateData.rawMessages = JSON.stringify(messages.map(message => pickFields(message, ['role', 'content'])));
      }

      if (Object.keys(updateData).length === 0) {
        return NextResponse.json(
          {
            success: false,
            message: '没有有效的更新字段'
          },
          { status: 400 }
        );
      }

      const updatedConversation = await updateDatasetConversation(conversationId, updateData);

      return NextResponse.json({
        success: true,
        data: updatedConversation
      });
    } catch (error) {
      console.error('更新多轮对话数据集失败:', error);
      return NextResponse.json(
        {
          success: false,
          message: error.message
        },
        { status: 500 }
      );
    }
  }
);

/**
 * 删除多轮对话数据集
 */
export const DELETE = withAuth(
  { scope: 'project', ids: { params: { conversationId: 'datasetConversations' } } },
  async (request, { params }) => {
    try {
      const { projectId, conversationId } = params;

      // 验证对话数据集是否存在且属于项目
      const conversation = await getDatasetConversationById(conversationId);

      if (!conversation) {
        return NextResponse.json(
          {
            success: false,
            message: '对话数据集不存在'
          },
          { status: 404 }
        );
      }

      if (conversation.projectId !== projectId) {
        return NextResponse.json(
          {
            success: false,
            message: '对话数据集不属于指定项目'
          },
          { status: 403 }
        );
      }

      await deleteDatasetConversation(conversationId);

      return NextResponse.json({
        success: true,
        message: '删除成功'
      });
    } catch (error) {
      console.error('删除多轮对话数据集失败:', error);
      return NextResponse.json(
        {
          success: false,
          message: error.message
        },
        { status: 500 }
      );
    }
  }
);
