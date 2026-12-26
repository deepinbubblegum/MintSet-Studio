'use client';

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { selectedModelInfoAtom } from '@/lib/store';
import { useAtomValue } from 'jotai/index';
import { toast } from 'sonner';
import i18n from '@/lib/i18n';
import axios from 'axios';

/**
 * 文件处理的自定义Hook
 * @param {string} projectId - 项目ID
 * @returns {Object} - 文件处理操作方法
 */
export default function useFileProcessing(projectId) {
  const { t } = useTranslation();
  const model = useAtomValue(selectedModelInfoAtom);

  /**
   * 处理文件
   * @param {Array} files - 文件列表
   * @param {string} pdfStrategy - PDF处理策略
   * @param {string} selectedViosnModel - 选定的视觉模型
   * @returns {Promise<boolean>} whether the task was started
   */
  const handleFileProcessing = useCallback(
    async (files, pdfStrategy, selectedViosnModel, domainTreeAction) => {
      try {
        const currentLanguage = i18n.language;

        const response = await axios.post(`/api/projects/${projectId}/tasks`, {
          taskType: 'file-processing',
          modelConfigId: model?.id,
          language: currentLanguage,
          detail: '文件处理任务',
          note: {
            visionModelConfigId: selectedViosnModel,
            projectId,
            fileList: files,
            strategy: pdfStrategy,
            domainTreeAction
          }
        });

        if (response.data?.code !== 0) {
          throw new Error(t('textSplit.pdfProcessingFailed') + (response.data?.error || ''));
        }

        //提示后台任务进行中
        toast.success(t('textSplit.pdfProcessingToast'));
        return true;
      } catch (error) {
        toast.error(t('textSplit.pdfProcessingFailed') + (error.response?.data?.error || error.message), {
          duration: 8000
        });
        return false;
      }
    },
    [projectId, t, model]
  );

  return {
    handleFileProcessing
  };
}
