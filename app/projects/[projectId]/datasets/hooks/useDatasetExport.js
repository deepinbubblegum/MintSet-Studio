'use client';

import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import axios from 'axios';
import { formatDataBatch } from '@/lib/util/datasetFormat';
import { reportGoneItems } from '@/lib/util/gone-items';

const useDatasetExport = (projectId, onGone) => {
  const { t } = useTranslation();

  const handleExportError = error => {
    console.error('Export failed:', error);
    const data = error.response?.data;
    const gone = reportGoneItems(data, t);
    if (gone.length > 0) onGone(gone);
    else toast.error(data?.error || t('datasets.exportFailed'));
    return false;
  };

  /**
   * 分批导出数据集。传入 onProgress 表示数据量较大：浏览器支持时先选择保存位置，边读取边写入磁盘，避免内存溢出
   */
  const exportDatasets = async (exportOptions, onProgress) => {
    try {
      const batchSize = exportOptions.batchSize || 1000;
      let offset = 0;
      let after;
      let selectedIds = exportOptions.selectedIds;
      let hasMore = true;
      let totalProcessed = 0;
      let totalWritten = 0;
      let isFirstBatch = true;

      // 确定文件格式
      const fileFormat = exportOptions.fileFormat || 'json';
      const formatType = exportOptions.formatType || 'alpaca';
      const isDpo = formatType === 'dpo';

      // 生成文件名
      const formatSuffixMap = {
        alpaca: 'alpaca',
        multilingualthinking: 'multilingual-thinking',
        sharegpt: 'sharegpt',
        custom: 'custom'
      };
      const formatSuffix = formatSuffixMap[formatType] || formatType || 'export';
      const balanceSuffix = exportOptions.balanceMode ? '-balanced' : '';
      const dateStr = new Date().toISOString().slice(0, 10);
      const fileName = `datasets-${projectId}-${formatSuffix}${balanceSuffix}-${dateStr}.${fileFormat}`;

      // 创建可写流
      let fileStream;
      let writer;

      try {
        // 使用 showSaveFilePicker API（现代浏览器）
        if (onProgress && window.showSaveFilePicker) {
          const handle = await window.showSaveFilePicker({
            suggestedName: fileName,
            types: [
              {
                description: 'Dataset File',
                accept: {
                  'application/json': [`.${fileFormat}`]
                }
              }
            ]
          });
          fileStream = await handle.createWritable();
        } else {
          // 降级方案：使用内存缓冲区（但分块处理）
          fileStream = null;
        }
      } catch (err) {
        if (err?.name === 'AbortError') {
          return false;
        }

        // 不支持文件系统 API 时，使用降级方案
        fileStream = null;
      }

      // 如果不支持流式写入，使用分块累积方案
      let chunks = [];

      // 写入文件头（JSON数组开始或CSV表头）
      if (fileFormat === 'json') {
        if (fileStream) {
          await fileStream.write('[\n');
        } else {
          chunks.push('[\n');
        }
      } else if (fileFormat === 'csv') {
        // 写入CSV表头
        const headers = getCSVHeaders(formatType, exportOptions);
        const headerLine = headers.join(',') + '\n';
        if (fileStream) {
          await fileStream.write(headerLine);
        } else {
          chunks.push(headerLine);
        }
      }

      // 分批获取和写入数据
      while (hasMore) {
        const apiUrl = `/api/projects/${projectId}/datasets/export`;
        const requestBody = {
          offset: offset,
          after,
          batchSize: batchSize
        };

        // 如果有选中的数据集 ID，传递 ID 列表
        if (selectedIds?.length > 0) {
          requestBody.selectedIds = selectedIds;
        } else {
          requestBody.status = exportOptions.exportStatus;
          requestBody.onlyPairs = isDpo;
        }

        // 检查是否是平衡导出模式
        if (exportOptions.balanceMode && exportOptions.balanceConfig) {
          requestBody.balanceMode = true;
          requestBody.balanceConfig = exportOptions.balanceConfig;
        }

        const response = await axios.post(apiUrl, requestBody);
        const batchResult = response.data;

        // 如果需要包含文本块内容，批量查询并填充
        if (exportOptions.customFields?.includeChunk && batchResult.data.length > 0) {
          // Some keep the text of a block that is gone
          const withoutText = batchResult.data.filter(item => item.chunkName && !item.chunkContent);
          if (withoutText.length > 0) {
            const { data: contents } = await axios.post(`/api/projects/${projectId}/chunks/batch-content`, {
              chunkNames: withoutText.map(item => item.chunkName)
            });
            for (const item of withoutText) item.chunkContent = contents[item.chunkName];
          }
        }

        // 转换当前批次数据
        const formattedBatch = formatDataBatch(batchResult.data, exportOptions);

        // 写入当前批次；其数据可能已全部被删除
        if (formattedBatch.length === 0) {
          // Nothing to write, not even a separator
        } else if (fileFormat === 'json') {
          // 保持与原逻辑一致：JSON 导出为“格式化后的 JSON 数组”（2空格缩进）
          // 每条记录单独 stringify + 缩进，并在数组级别拼接，避免一次性 stringify 全量数据导致内存暴涨
          const batchContent = formattedBatch
            .map(item => {
              const pretty = JSON.stringify(item, null, 2);
              // 将对象的每一行整体再缩进 2 个空格，以符合数组元素缩进
              return '  ' + pretty.replace(/\n/g, '\n  ');
            })
            .join(',\n');

          const content = isFirstBatch ? batchContent : ',\n' + batchContent;

          if (fileStream) {
            await fileStream.write(content);
          } else {
            chunks.push(content);
          }
        } else if (fileFormat === 'jsonl') {
          const batchContent = formattedBatch.map(item => JSON.stringify(item)).join('\n') + '\n';

          if (fileStream) {
            await fileStream.write(batchContent);
          } else {
            chunks.push(batchContent);
          }
        } else if (fileFormat === 'csv') {
          const batchContent = formatBatchToCSV(formattedBatch, formatType, exportOptions);

          if (fileStream) {
            await fileStream.write(batchContent);
          } else {
            chunks.push(batchContent);
          }
        }

        hasMore = batchResult.hasMore;
        offset = batchResult.offset;
        after = batchResult.after;
        // 平衡导出：第一批已确定全部 ID
        selectedIds = batchResult.selectedIds ?? selectedIds;
        totalProcessed += batchResult.data.length;
        totalWritten += formattedBatch.length;
        if (formattedBatch.length > 0) isFirstBatch = false;

        // 通知进度更新
        if (onProgress) {
          onProgress({
            processed: totalProcessed,
            currentBatch: batchResult.data.length,
            hasMore
          });
        }

        // 避免过快请求
        if (hasMore) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      }

      if (isDpo && totalWritten === 0) {
        await fileStream?.abort();
        toast.error(t('export.dpo.none'));
        return false;
      }

      // 写入文件尾
      if (fileFormat === 'json') {
        if (fileStream) {
          await fileStream.write('\n]\n');
          await fileStream.close();
        } else {
          chunks.push('\n]\n');
        }
      } else {
        if (fileStream) {
          await fileStream.close();
        }
      }

      // 如果使用内存缓冲方案，现在触发下载
      if (!fileStream) {
        downloadFromChunks(chunks, fileName);
      }

      toast.success(
        isDpo ? t('export.dpo.done', { total: totalWritten.toLocaleString() }) : t('datasets.exportSuccess')
      );
      return true;
    } catch (error) {
      return handleExportError(error);
    }
  };

  // 从内存块下载文件（优化版本，使用 Blob 流）
  const downloadFromChunks = (chunks, fileName) => {
    // 使用 Blob 构造函数，它会自动处理大数据
    const blob = new Blob(chunks, { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    // 延迟释放 URL，确保下载开始
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // 获取CSV表头
  const getCSVHeaders = (formatType, exportOptions) => {
    if (formatType === 'alpaca') {
      return ['instruction', 'input', 'output', 'system'];
    } else if (formatType === 'sharegpt') {
      return ['messages'];
    } else if (formatType === 'multilingualthinking') {
      return ['reasoning_language', 'developer', 'user', 'analysis', 'final', 'messages'];
    } else if (formatType === 'custom') {
      const { questionField, answerField, cotField, includeLabels, includeChunk, questionOnly } =
        exportOptions.customFields;
      const headers = [questionField];
      if (!questionOnly) {
        headers.push(answerField);
        if (exportOptions.includeCOT && cotField) {
          headers.push(cotField);
        }
      }
      if (includeLabels) headers.push('label');
      if (includeChunk) headers.push('chunk');
      return headers;
    }
    return [];
  };

  // 将批次格式化为CSV行
  const formatBatchToCSV = (formattedBatch, formatType, exportOptions) => {
    const headers = getCSVHeaders(formatType, exportOptions);
    return (
      formattedBatch
        .map(item => {
          return headers
            .map(header => {
              let field = item[header]?.toString() || '';
              // 对于复杂对象，转换为JSON字符串
              if (typeof item[header] === 'object') {
                field = JSON.stringify(item[header]);
              }
              // CSV转义
              if (field.includes(',') || field.includes('\n') || field.includes('"')) {
                field = `"${field.replace(/"/g, '""')}"`;
              }
              return field;
            })
            .join(',');
        })
        .join('\n') + '\n'
    );
  };

  return { exportDatasets };
};

export default useDatasetExport;
export { useDatasetExport };
