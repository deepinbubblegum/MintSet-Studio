import { useState, useEffect } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';

export function useMonitoringData() {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [summaryData, setSummaryData] = useState({
    summary: {
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalCalls: 0,
      successCalls: 0,
      failedCalls: 0,
      totalLatency: 0,
      avgLatency: 0,
      avgTokensPerCall: 0,
      failureRate: 0
    },
    trend: [],
    modelDistribution: [],
    projects: [],
    providers: []
  });

  const [logsData, setLogsData] = useState({
    details: [],
    total: 0,
    page: 1,
    pageSize: 10,
    totalPages: 0
  });

  const [filters, setFilters] = useState({
    timeRange: '7d',
    projectId: 'all',
    provider: 'all',
    status: 'all'
  });

  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 10
  });

  const [searchTerm, setSearchTerm] = useState('');
  // What is searched for: the term, once the typing pauses
  const [search, setSearch] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => {
      if (searchTerm === search) return;
      setSearch(searchTerm);
      setPagination(prev => ({ ...prev, page: 1 })); // 重置到第一页
    }, 400);
    return () => clearTimeout(timer);
  }, [searchTerm, search]);

  // 获取汇总数据
  useEffect(() => {
    let isCurrent = true;
    axios
      .get('/api/monitoring/summary', { params: filters })
      .then(({ data }) => isCurrent && setSummaryData(data))
      .catch(error => {
        console.error('Failed to fetch monitoring summary:', error);
        if (isCurrent) toast.error(t('monitoring.errors.fetchSummaryFailed'));
      })
      // Only the first time: the page without its table would also lose what is being typed there
      .finally(() => isCurrent && setLoading(false));
    return () => {
      isCurrent = false;
    };
  }, [filters, t]);

  const getLogs = async page =>
    (await axios.get('/api/monitoring/logs', { params: { ...filters, search, ...page } })).data;

  // 获取日志列表
  useEffect(() => {
    let isCurrent = true;
    getLogs(pagination)
      .then(data => isCurrent && setLogsData(data))
      .catch(error => {
        console.error('Failed to fetch monitoring logs:', error);
        if (isCurrent) toast.error(t('monitoring.errors.fetchLogsFailed'));
      });
    return () => {
      isCurrent = false;
    };
  }, [filters, pagination, search, t]);

  /** Every log that the filters and the search leave, not only the page that is shown */
  const fetchAllLogs = async () => {
    // New calls move the pages along, so that a row can come twice
    const rows = new Map();
    for (let page = 1, totalPages = 1; page <= totalPages; page++) {
      const data = await getLogs({ page, pageSize: 1000 });
      data.details.forEach(row => rows.set(row.id, row));
      totalPages = data.totalPages;
    }
    return [...rows.values()];
  };

  const handleFilterChange = (key, value) => {
    setFilters(prev => ({ ...prev, [key]: value }));
    setPagination(prev => ({ ...prev, page: 1 })); // 重置到第一页
  };

  const handlePageChange = newPage => {
    setPagination(prev => ({ ...prev, page: newPage }));
  };

  const handlePageSizeChange = newPageSize => {
    setPagination({ page: 1, pageSize: newPageSize });
  };

  return {
    loading,
    summaryData,
    logsData,
    filters,
    pagination,
    searchTerm,
    handleFilterChange,
    handlePageChange,
    handlePageSizeChange,
    handleSearchChange: setSearchTerm,
    fetchAllLogs
  };
}
