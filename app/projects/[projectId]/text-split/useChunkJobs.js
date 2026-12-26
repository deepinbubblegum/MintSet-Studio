'use client';

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '@/lib/i18n';
import request from '@/lib/util/request';
import { toast } from 'sonner';

const QUESTIONS = {
  route: 'questions',
  taskType: 'question-generation',
  succeeded: 'textSplit.questionsGeneratedSuccess',
  failed: 'textSplit.generateQuestionsFailed'
};
const CLEANING = {
  route: 'clean',
  taskType: 'data-cleaning',
  succeeded: 'textSplit.dataCleaningSuccess',
  failed: 'textSplit.dataCleaningFailed'
};

/** What the AI does with text blocks: one block at once, several in a task */
export default function useChunkJobs(projectId) {
  const { t } = useTranslation();

  const run = useCallback(
    async (job, chunkIds, selectedModelInfo, fetchChunks) => {
      try {
        if (!chunkIds || chunkIds.length === 0) return;

        if (!selectedModelInfo) {
          throw new Error(t('textSplit.selectModelFirst'));
        }

        const post = (route, body) =>
          request(`/api/projects/${projectId}/${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ modelConfigId: selectedModelInfo.id, language: i18n.language, ...body })
          });

        if (chunkIds.length === 1) {
          const chunkId = chunkIds[0];
          const response = await post(`chunks/${chunkId}/${job.route}`);
          if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.error || t(job.failed, { chunkId }));
          }

          const { total, originalLength, cleanedLength } = await response.json();
          toast.success(t(job.succeeded, { total, originalLength, cleanedLength }));

          if (fetchChunks) fetchChunks();
          return;
        }

        const response = await post('tasks', { taskType: job.taskType, note: { chunkIds } });
        if (!response.ok) {
          const errorData = await response.json();
          throw new Error(errorData.error || t('tasks.createFailed'));
        }

        const data = await response.json();
        if (data?.code !== 0) {
          throw new Error(data?.message || t('tasks.createFailed'));
        }

        toast.success(t('tasks.createSuccess'));
      } catch (error) {
        toast.error(error.message);
      }
    },
    [projectId, t]
  );

  return {
    handleGenerateQuestions: (...args) => run(QUESTIONS, ...args),
    handleDataCleaning: (...args) => run(CLEANING, ...args)
  };
}
