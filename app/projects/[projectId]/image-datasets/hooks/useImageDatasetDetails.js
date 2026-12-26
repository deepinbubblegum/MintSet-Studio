'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import axios from 'axios';

export default function useImageDatasetDetails(projectId, datasetId) {
  const router = useRouter();
  const { t } = useTranslation();

  const [currentDataset, setCurrentDataset] = useState(null);
  const [loading, setLoading] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [unconfirming, setUnconfirming] = useState(false);
  const [datasetsAllCount, setDatasetsAllCount] = useState(0);
  const [datasetsConfirmCount, setDatasetsConfirmCount] = useState(0);

  // 获取数据集列表信息
  const fetchDatasetsList = useCallback(async () => {
    try {
      // Use two lightweight requests (pageSize=1) to get total and confirmed counts
      const [allResponse, confirmedResponse] = await Promise.all([
        axios.get(`/api/projects/${projectId}/image-datasets?page=1&pageSize=1&idsOnly=true`),
        axios.get(`/api/projects/${projectId}/image-datasets?page=1&pageSize=1&confirmed=true&idsOnly=true`)
      ]);
      setDatasetsAllCount(allResponse.data.total || 0);
      setDatasetsConfirmCount(confirmedResponse.data.total || 0);
    } catch (error) {
      console.error('Failed to fetch datasets list:', error);
    }
  }, [projectId]);

  // 获取当前数据集详情
  const fetchDatasetDetail = useCallback(async () => {
    try {
      setLoading(true);
      const response = await axios.get(`/api/projects/${projectId}/image-datasets/${datasetId}`);
      setCurrentDataset(response.data);
    } catch (error) {
      console.error('Failed to fetch dataset detail:', error);
      toast.error(t('imageDatasets.fetchDetailFailed', '获取详情失败'));
    } finally {
      setLoading(false);
    }
  }, [projectId, datasetId, t]);

  useEffect(() => {
    if (projectId && datasetId) {
      fetchDatasetDetail();
      fetchDatasetsList();
    }
  }, [projectId, datasetId, fetchDatasetDetail, fetchDatasetsList]);

  // 更新数据集. Throws when it fails, so that nobody goes on as if it had worked
  const updateDataset = useCallback(
    async updates => {
      try {
        const { data } = await axios.put(`/api/projects/${projectId}/image-datasets/${datasetId}`, updates);
        toast.success(t('imageDatasets.updateSuccess', '更新成功'));
        // Not loaded again: that would close the answer that somebody is typing
        setCurrentDataset(prev => ({ ...prev, ...data }));
      } catch (error) {
        console.error('Failed to update dataset:', error);
        toast.error(t('imageDatasets.updateFailed', '更新失败'));
        throw error;
      }
      await fetchDatasetsList();
    },
    [projectId, datasetId, t, fetchDatasetsList]
  );

  /** The id of the answer before ("prev") or after ("next") this one, or undefined at the end of the list */
  const findNeighbourId = useCallback(
    async direction =>
      (await axios.get(`/api/projects/${projectId}/image-datasets/${datasetId}?operateType=${direction}`)).data?.id,
    [projectId, datasetId]
  );

  // 翻页导航
  const handleNavigate = useCallback(
    async direction => {
      try {
        const id = await findNeighbourId(direction);
        if (id) router.push(`/projects/${projectId}/image-datasets/${id}`);
        else toast.warning(t(direction === 'next' ? 'common.lastItem' : 'common.firstItem'));
      } catch (error) {
        console.error('Failed to navigate:', error);
        toast.error(t('common.navigationFailed', '导航失败'));
      }
    },
    [projectId, findNeighbourId, router, t]
  );

  // 确认保留
  const handleConfirm = useCallback(async () => {
    setConfirming(true);
    try {
      await updateDataset({ confirmed: true });
      // 确认后导航到下一条
      await handleNavigate('next');
    } catch {
      // updateDataset has said so
    } finally {
      setConfirming(false);
    }
  }, [updateDataset, handleNavigate]);

  // 取消确认
  const handleUnconfirm = useCallback(async () => {
    setUnconfirming(true);
    try {
      await updateDataset({ confirmed: false });
    } catch {
      // updateDataset has said so
    } finally {
      setUnconfirming(false);
    }
  }, [updateDataset]);

  // 删除数据集
  const handleDelete = useCallback(async () => {
    if (confirm(t('imageDatasets.deleteConfirm', '确定要删除这个数据集吗？'))) {
      try {
        // Asked first, as a deleted row has no neighbours
        const nextId = (await findNeighbourId('next')) ?? (await findNeighbourId('prev'));
        await axios.delete(`/api/projects/${projectId}/image-datasets/${datasetId}`);
        toast.success(t('imageDatasets.deleteSuccess', '删除成功'));
        router.replace(`/projects/${projectId}/image-datasets${nextId ? `/${nextId}` : ''}`);
      } catch (error) {
        console.error('Failed to delete dataset:', error);
        toast.error(t('imageDatasets.deleteFailed', '删除失败'));
      }
    }
  }, [projectId, datasetId, findNeighbourId, router, t]);

  return {
    currentDataset,
    loading,
    confirming,
    unconfirming,
    datasetsAllCount,
    datasetsConfirmCount,
    updateDataset,
    handleNavigate,
    handleConfirm,
    handleUnconfirm,
    handleDelete
  };
}
