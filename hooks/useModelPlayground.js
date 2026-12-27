'use client';

import { useState, useEffect } from 'react';
import { useAtomValue } from 'jotai/index';
import { modelConfigListAtom } from '@/lib/store';
import { useTranslation } from 'react-i18next';
import { splitThinking } from '@/lib/util/thinking';

export default function useModelPlayground(projectId, defaultModelId = null) {
  const { t } = useTranslation();
  // 状态管理
  const [selectedModels, setSelectedModels] = useState(defaultModelId ? [defaultModelId] : []);
  const [loading, setLoading] = useState({});
  const [userInput, setUserInput] = useState('');
  const [conversations, setConversations] = useState({});
  const [error, setError] = useState(null);
  const [outputMode, setOutputMode] = useState('normal'); // 'normal' 或 'streaming'
  const [uploadedImage, setUploadedImage] = useState(null); // 存储上传的图片Base64

  const availableModels = useAtomValue(modelConfigListAtom);

  // 初始化会话状态
  useEffect(() => {
    if (selectedModels.length > 0) {
      const initialConversations = {};
      selectedModels.forEach(modelId => {
        if (!conversations[modelId]) {
          initialConversations[modelId] = [];
        }
      });

      if (Object.keys(initialConversations).length > 0) {
        setConversations(prev => ({
          ...prev,
          ...initialConversations
        }));
      }
    }
  }, [selectedModels]);

  // 处理模型选择
  const handleModelSelection = event => {
    const {
      target: { value }
    } = event;

    // 限制最多选择 3 个模型
    const selectedValues = typeof value === 'string' ? value.split(',') : value;
    const limitedSelection = selectedValues.slice(0, 3);

    setSelectedModels(limitedSelection);
  };

  // 处理用户输入
  const handleInputChange = e => {
    setUserInput(e.target.value);
  };

  // 处理图片上传
  const handleImageUpload = e => {
    const file = e.target.files[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        setUploadedImage(reader.result);
      };
      reader.readAsDataURL(file);
    }
  };

  // 删除已上传的图片
  const handleRemoveImage = () => {
    setUploadedImage(null);
  };

  // 处理输出模式切换
  const handleOutputModeChange = event => {
    setOutputMode(event.target.value);
  };

  const isBusy = Object.values(loading).some(Boolean);
  // Only a model that sees images can answer without a text
  const isVision = id => availableModels.find(model => model.id === id)?.type === 'vision';
  const canSend =
    selectedModels.length > 0 &&
    !isBusy &&
    Boolean(userInput.trim() || (uploadedImage && selectedModels.every(isVision)));

  // 发送消息给所有选中的模型
  const handleSendMessage = async () => {
    if (!canSend) return;

    // 获取用户输入
    const input = userInput.trim();
    setUserInput('');

    // 获取图片（如果有的话）
    const image = uploadedImage;
    setUploadedImage(null); // 清除图片

    // 更新所有选中模型的对话
    const updatedConversations = { ...conversations };
    selectedModels.forEach(modelId => {
      if (!updatedConversations[modelId]) {
        updatedConversations[modelId] = [];
      }
      // 检查是否有图片并且当前模型是视觉模型
      const model = availableModels.find(m => m.id === modelId);
      const isVisionModel = model && model.type === 'vision';

      if (isVisionModel && image) {
        // 如果是视觉模型并且有图片，使用复合格式
        updatedConversations[modelId].push({
          role: 'user',
          content: [
            { type: 'text', text: input || t('playground.describeImage') },
            { type: 'image_url', image_url: { url: image } }
          ]
        });
      } else {
        // 其他情况使用纯文本
        updatedConversations[modelId].push({
          role: 'user',
          content: input
        });
      }
    });

    setConversations(updatedConversations);

    // 为每个模型设置独立的加载状态
    const updatedLoading = {};
    selectedModels.forEach(modelId => {
      updatedLoading[modelId] = true;
    });
    setLoading(updatedLoading);

    // 为每个模型单独发送请求
    selectedModels.forEach(async modelId => {
      const model = availableModels.find(m => m.id === modelId);
      if (!model) {
        // 模型配置不存在
        const modelConversation = [...(updatedConversations[modelId] || [])];

        // 更新对话状态
        setConversations(prev => ({
          ...prev,
          [modelId]: [...modelConversation, { role: 'error', content: t('models.configNotFound') }]
        }));

        // 更新加载状态
        setLoading(prev => ({ ...prev, [modelId]: false }));
        return;
      }

      try {
        // 检查是否是视觉模型且有图片
        const isVisionModel = model.type === 'vision';

        // 构建请求消息
        let requestMessages = [...updatedConversations[modelId]]; // 复制当前消息历史

        // 如果是vision模型并且有图片，将最后一条用户消息替换为包含图片的消息
        if (isVisionModel && image && requestMessages.length > 0) {
          // 找到最后一条用户消息
          const lastUserMsgIndex = requestMessages.length - 1;
          // 替换为包含图片的消息
          requestMessages[lastUserMsgIndex] = {
            role: 'user',
            content: [
              { type: 'text', text: input || t('playground.describeImage') },
              { type: 'image_url', image_url: { url: image } }
            ]
          };
        }

        // 根据输出模式选择不同的处理方式
        if (outputMode === 'streaming') {
          // 流式输出处理
          // 先添加一个空的助手回复，用于后续流式更新
          setConversations(prev => {
            const modelConversation = [...(prev[modelId] || [])];
            return {
              ...prev,
              [modelId]: [
                ...modelConversation,
                {
                  role: 'assistant',
                  content: '',
                  isStreaming: true,
                  thinking: '', // 添加推理过程字段
                  showThinking: true // 默认显示推理过程
                }
              ]
            };
          });

          const response = await fetch(`/api/projects/${projectId}/playground/chat/stream`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              modelConfigId: modelId,
              messages: requestMessages
            })
          });

          if (!response.ok) {
            const { error } = await response.json().catch(() => ({}));
            throw new Error(error || `HTTP error! status: ${response.status}`);
          }

          const reader = response.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let fullContent = '';

          for (;;) {
            const { done, value } = await reader.read();
            // At the end also what is left of a character that was cut
            fullContent += done ? decoder.decode() : decoder.decode(value, { stream: true });
            const { content, thinking } = splitThinking(fullContent, done);

            // 更新最后一条消息的内容，包括思维链
            setConversations(prev => ({
              ...prev,
              [modelId]: [
                ...prev[modelId].slice(0, -1),
                { role: 'assistant', content, thinking, showThinking: thinking.length > 0, isStreaming: !done }
              ]
            }));
            if (done) break;
          }
        } else {
          // 普通输出处理
          const response = await fetch(`/api/projects/${projectId}/playground/chat`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              modelConfigId: modelId,
              messages: requestMessages
            })
          });

          // 获取响应数据
          const data = await response.json();

          // 独立更新此模型的对话状态
          setConversations(prev => {
            const modelConversation = [...(prev[modelId] || [])];

            if (response.ok) {
              // 处理可能包含思考链的内容
              const { content, thinking } = splitThinking(data.response ?? '', true);

              return {
                ...prev,
                [modelId]: [
                  ...modelConversation,
                  {
                    role: 'assistant',
                    content: content,
                    thinking: thinking,
                    showThinking: thinking ? true : false
                  }
                ]
              };
            } else {
              return {
                ...prev,
                [modelId]: [
                  ...modelConversation,
                  { role: 'error', content: `${t('common.error')}: ${data.error || t('common.failed')}` }
                ]
              };
            }
          });
        }
      } catch (error) {
        console.error(`请求模型 ${model.name} 失败:`, error);

        // 独立更新此模型的对话状态 - 添加错误消息
        setConversations(prev => {
          // The answer that was being streamed stays only if some of it came
          const modelConversation = (prev[modelId] || [])
            .filter(message => !message.isStreaming || message.content || message.thinking)
            .map(message => (message.isStreaming ? { ...message, isStreaming: false } : message));
          return {
            ...prev,
            [modelId]: [...modelConversation, { role: 'error', content: `${t('common.error')}: ${error.message}` }]
          };
        });
      } finally {
        // 更新此模型的加载状态
        setLoading(prev => ({ ...prev, [modelId]: false }));
      }
    });
  };

  // 清空所有对话
  const handleClearConversations = () => {
    const clearedConversations = {};
    selectedModels.forEach(modelId => {
      clearedConversations[modelId] = [];
    });
    setConversations(clearedConversations);
  };

  return {
    availableModels,
    selectedModels,
    loading,
    isBusy,
    canSend,
    userInput,
    conversations,
    error,
    outputMode,
    uploadedImage,
    handleModelSelection,
    handleInputChange,
    handleImageUpload,
    handleRemoveImage,
    handleSendMessage,
    handleClearConversations,
    handleOutputModeChange
  };
}
