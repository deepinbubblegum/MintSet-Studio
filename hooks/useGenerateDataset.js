import { useCallback } from 'react';
import { toast } from 'sonner';
import i18n from '@/lib/i18n';
import axios from 'axios';
import { useAtomValue } from 'jotai/index';
import { selectedModelInfoAtom } from '@/lib/store';
import { useTranslation } from 'react-i18next';

export function useGenerateDataset() {
  const model = useAtomValue(selectedModelInfoAtom);
  const { t } = useTranslation();

  const generateSingleDataset = useCallback(
    async ({ projectId, questionId, questionInfo, imageId, imageName }) => {
      // 获取模型参数
      if (!model) {
        toast.error(t('models.configNotFound'));
        return null;
      }

      // 判断是否为图片问题
      const isImageQuestion = !!imageId;

      // 调用API生成数据集
      const currentLanguage = i18n.language;

      if (isImageQuestion) {
        // 图片问题：调用图片数据集生成接口
        toast.promise(
          axios.post(`/api/projects/${projectId}/images/datasets`, {
            imageName,
            question: { question: questionInfo, id: questionId },
            modelConfigId: model?.id,
            language: currentLanguage
          }),
          {
            loading: t('datasets.generating'),
            description: `${imageName}\n${questionInfo}`,
            position: 'top-right',
            success: t('common.success'),
            error: error => {
              return t('datasets.generateFailed', { error: error.response?.data?.error });
            }
          }
        );
      } else {
        // 文本问题：调用普通数据集生成接口
        toast.promise(
          axios.post(`/api/projects/${projectId}/datasets`, {
            questionId,
            modelConfigId: model?.id,
            language: currentLanguage
          }),
          {
            loading: t('datasets.generating'),
            description: questionInfo,
            position: 'top-right',
            success: t('common.success'),
            error: error => {
              return t('datasets.generateFailed', { error: error.response?.data?.error });
            }
          }
        );
      }
    },
    [model, t]
  );

  return { generateSingleDataset };
}
