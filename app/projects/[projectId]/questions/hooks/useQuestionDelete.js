'use client';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { toast } from 'sonner';
import { goneToast, without } from '@/lib/util/gone-items';

export function useQuestionDelete(projectId, onDeleteSuccess) {
  const { t } = useTranslation();

  // 确认对话框状态
  const [confirmDialog, setConfirmDialog] = useState({
    open: false,
    title: '',
    content: '',
    confirmAction: null
  });

  const handleDeleteError = (error, setSelectedQuestions, message) => {
    const { error: reason, missingIds = [] } = error.response?.data ?? {};
    if (missingIds.length === 0) return reason || message;
    setSelectedQuestions(without(missingIds));
    onDeleteSuccess?.();
    return goneToast(t);
  };

  // 执行单个问题删除
  const executeDeleteQuestion = async (questionId, selectedQuestions, setSelectedQuestions) => {
    toast.promise(axios.delete(`/api/projects/${projectId}/questions/${questionId}`), {
      loading: t('common.deleting'),
      success: data => {
        // 更新选中状态
        setSelectedQuestions(prev => (prev.includes(questionId) ? prev.filter(id => id !== questionId) : prev));
        // 调用成功回调
        if (onDeleteSuccess) {
          onDeleteSuccess();
        }
        return t('common.deleteSuccess');
      },
      error: error => handleDeleteError(error, setSelectedQuestions, t('questions.deleteFailed'))
    });
  };

  // 确认删除单个问题
  const confirmDeleteQuestion = (questionId, selectedQuestions, setSelectedQuestions) => {
    setConfirmDialog({
      open: true,
      title: t('common.confirmDelete'),
      content: t('common.confirmDeleteQuestion'),
      confirmAction: () => executeDeleteQuestion(questionId, selectedQuestions, setSelectedQuestions)
    });
  };

  // 处理删除单个问题的入口函数
  const handleDeleteQuestion = (questionId, selectedQuestions, setSelectedQuestions) => {
    confirmDeleteQuestion(questionId, selectedQuestions, setSelectedQuestions);
  };

  // 执行批量删除问题
  const executeBatchDeleteQuestions = async (selectedQuestions, setSelectedQuestions) => {
    toast.promise(
      axios.delete(`/api/projects/${projectId}/questions/batch-delete`, {
        data: { questionIds: selectedQuestions }
      }),
      {
        loading: t('questions.batchDeleting', { count: selectedQuestions.length }),
        success: data => {
          // 调用成功回调
          if (onDeleteSuccess) {
            onDeleteSuccess();
          }
          // 清空选中状态
          setSelectedQuestions([]);
          return t('questions.batchDeleteSuccess', { count: selectedQuestions.length });
        },
        error: error => handleDeleteError(error, setSelectedQuestions, t('questions.batchDeleteFailed'))
      }
    );
  };

  // 确认批量删除问题
  const confirmBatchDeleteQuestions = (selectedQuestions, setSelectedQuestions) => {
    if (selectedQuestions.length === 0) {
      toast.warning(t('questions.noQuestionsSelected'));
      return;
    }

    setConfirmDialog({
      open: true,
      title: t('questions.batchDeleteTitle'),
      content: t('questions.batchDeleteConfirm', { count: selectedQuestions.length }),
      confirmAction: () => executeBatchDeleteQuestions(selectedQuestions, setSelectedQuestions)
    });
  };

  // 处理批量删除问题的入口函数
  const handleBatchDeleteQuestions = (selectedQuestions, setSelectedQuestions) => {
    confirmBatchDeleteQuestions(selectedQuestions, setSelectedQuestions);
  };

  // 关闭确认对话框
  const closeConfirmDialog = () => {
    setConfirmDialog({
      open: false,
      title: '',
      content: '',
      confirmAction: null
    });
  };

  // 确认对话框的确认操作
  const handleConfirmAction = () => {
    closeConfirmDialog();
    if (confirmDialog.confirmAction) {
      confirmDialog.confirmAction();
    }
  };

  return {
    // 状态
    confirmDialog,

    // 方法
    handleDeleteQuestion,
    handleBatchDeleteQuestions,
    closeConfirmDialog,
    handleConfirmAction
  };
}
