'use client';

import { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { toast } from 'sonner';
import {
  Container,
  Box,
  Typography,
  Paper,
  Grid,
  Button,
  Chip,
  CircularProgress,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Pagination,
  LinearProgress,
  useTheme,
  alpha
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import RefreshIcon from '@mui/icons-material/Refresh';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import HealthAndSafetyIcon from '@mui/icons-material/HealthAndSafety';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip as RechartsTooltip, CartesianGrid } from 'recharts';

const ISSUE_META = [
  { code: 'empty_answer', severity: 'error' },
  { code: 'invalid_json', severity: 'error' },
  { code: 'text_artifact', severity: 'error' },
  { code: 'exact_duplicate', severity: 'warning' },
  { code: 'conflicting_answer', severity: 'warning' },
  { code: 'short_answer', severity: 'warning' },
  { code: 'low_score', severity: 'warning' },
  { code: 'missing_cot', severity: 'info' },
  { code: 'unconfirmed', severity: 'info' }
];

function SeverityIcon({ severity }) {
  if (severity === 'error') return <ErrorOutlineIcon fontSize="small" color="error" />;
  if (severity === 'warning') return <WarningAmberIcon fontSize="small" color="warning" />;
  return <InfoOutlinedIcon fontSize="small" color="info" />;
}

export default function DatasetQualityPage() {
  const { t } = useTranslation();
  const { projectId } = useParams();
  const router = useRouter();
  const theme = useTheme();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [issueFilter, setIssueFilter] = useState('any_issue');
  const [page, setPage] = useState(1);

  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    // An answer for a filter that is no longer chosen must not replace the list
    let isCurrent = true;
    setLoading(true);
    axios
      .get(`/api/projects/${projectId}/datasets/quality`, { params: { issue: issueFilter, page, pageSize: 20 } })
      .then(res => isCurrent && setData(res.data))
      .catch(error => {
        console.error('Failed to load dataset quality:', error);
        if (isCurrent) toast.error(error.response?.data?.error || t('quality.loadError'));
      })
      .finally(() => isCurrent && setLoading(false));
    return () => {
      isCurrent = false;
    };
  }, [projectId, issueFilter, page, reloadKey]);

  const handleSelectIssue = code => {
    setPage(1);
    setIssueFilter(prev => (prev === code ? 'any_issue' : code));
  };

  const summary = data?.summary;
  const healthScore = summary?.healthScore ?? 0;
  const scoreColor = healthScore >= 85 ? 'success' : healthScore >= 60 ? 'warning' : 'error';
  const scoreChartData = (data?.scoreDistribution || []).map(item => ({
    name: item.label === 'unscored' ? t('quality.unscored') : `${item.label}★`,
    count: item.count
  }));
  const labelChartData = (data?.labelDistribution || []).map(item => ({
    name: item.label === null ? t('quality.otherLabels') : item.label || t('quality.unlabeled'),
    count: item.count
  }));

  return (
    <Container maxWidth="xl" sx={{ mt: 4, mb: 8 }}>
      {/* Header */}
      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 2,
          mb: 3
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <HealthAndSafetyIcon color="primary" sx={{ fontSize: 32 }} />
          <Box>
            <Typography variant="h4" component="h1">
              {t('quality.title')}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {t('quality.subtitle')}
            </Typography>
          </Box>
        </Box>
        <Box sx={{ display: 'flex', gap: 1.5 }}>
          <Button
            variant="outlined"
            startIcon={<ArrowBackIcon />}
            onClick={() => router.push(`/projects/${projectId}/datasets`)}
          >
            {t('quality.backToDatasets')}
          </Button>
          <Button
            variant="contained"
            startIcon={<RefreshIcon />}
            disabled={loading}
            onClick={() => setReloadKey(key => key + 1)}
          >
            {t('quality.refresh')}
          </Button>
        </Box>
      </Box>

      {loading && !data ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', py: 12 }}>
          <CircularProgress />
        </Box>
      ) : !summary ? (
        <Paper sx={{ p: 8, textAlign: 'center', borderRadius: 3 }}>
          <ErrorOutlineIcon color="error" sx={{ fontSize: 56, mb: 2 }} />
          <Typography variant="h5">{t('quality.loadError')}</Typography>
        </Paper>
      ) : summary.total === 0 ? (
        <Paper sx={{ p: 8, textAlign: 'center', borderRadius: 3 }}>
          <HealthAndSafetyIcon sx={{ fontSize: 56, color: 'text.disabled', mb: 2 }} />
          <Typography variant="h5" gutterBottom>
            {t('quality.emptyTitle')}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
            {t('quality.emptyDescription')}
          </Typography>
          <Button variant="contained" onClick={() => router.push(`/projects/${projectId}/datasets`)}>
            {t('quality.backToDatasets')}
          </Button>
        </Paper>
      ) : (
        <>
          {/* Health Score Hero */}
          <Paper
            elevation={0}
            sx={{
              p: 3,
              mb: 3,
              borderRadius: 3,
              border: `1px solid ${theme.palette.divider}`,
              bgcolor: alpha(theme.palette[scoreColor].main, 0.06)
            }}
          >
            <Grid container spacing={3} alignItems="center">
              <Grid item xs={12} md={4}>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ textTransform: 'uppercase', letterSpacing: 1 }}
                >
                  {t('quality.healthScoreLabel')}
                </Typography>
                <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, my: 0.5 }}>
                  <Typography variant="h2" component="div" sx={{ fontWeight: 700, color: `${scoreColor}.main` }}>
                    {healthScore}
                  </Typography>
                  <Typography variant="h5" color="text.secondary">
                    / 100
                  </Typography>
                </Box>
                <LinearProgress
                  variant="determinate"
                  value={healthScore}
                  color={scoreColor}
                  sx={{ height: 8, borderRadius: 4, mt: 1 }}
                />
              </Grid>
              <Grid item xs={6} sm={4} md={2.5}>
                <Typography variant="caption" color="text.secondary">
                  {t('quality.totalDatasets')}
                </Typography>
                <Typography variant="h4" sx={{ fontWeight: 600 }}>
                  {summary.total.toLocaleString()}
                </Typography>
              </Grid>
              <Grid item xs={6} sm={4} md={2.5}>
                <Typography variant="caption" color="text.secondary">
                  {t('quality.readyForExport')}
                </Typography>
                <Typography variant="h4" sx={{ fontWeight: 600, color: 'success.main' }}>
                  {summary.readyCount.toLocaleString()}
                </Typography>
              </Grid>
              <Grid item xs={12} sm={4} md={3}>
                <Typography variant="caption" color="text.secondary">
                  {t('quality.blockingRows')}
                </Typography>
                <Typography
                  variant="h4"
                  sx={{ fontWeight: 600, color: summary.blockingAffectedCount > 0 ? 'error.main' : 'text.primary' }}
                >
                  {summary.blockingAffectedCount.toLocaleString()}
                </Typography>
              </Grid>
            </Grid>
          </Paper>

          {/* Issue Breakdown Cards */}
          <Typography variant="h6" sx={{ mb: 1.5 }}>
            {t('quality.issueBreakdown')}
          </Typography>
          <Grid container spacing={2} sx={{ mb: 3 }}>
            {ISSUE_META.map(({ code, severity }) => {
              const count = summary.issueCounts[code] || 0;
              const active = issueFilter === code;
              return (
                <Grid item xs={6} sm={4} key={code}>
                  <Paper
                    component="button"
                    type="button"
                    onClick={() => handleSelectIssue(code)}
                    elevation={0}
                    sx={{
                      width: '100%',
                      textAlign: 'left',
                      p: 2,
                      borderRadius: 2.5,
                      cursor: 'pointer',
                      bgcolor: active ? alpha(theme.palette.primary.main, 0.1) : 'background.paper',
                      border: `1.5px solid ${active ? theme.palette.primary.main : theme.palette.divider}`,
                      transition: 'all 0.15s ease',
                      '&:hover': {
                        borderColor: theme.palette.primary.main
                      },
                      '&:focus-visible': {
                        outline: `2px solid ${theme.palette.primary.main}`,
                        outlineOffset: 2
                      }
                    }}
                  >
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
                      <SeverityIcon severity={severity} />
                      <Chip size="small" label={count.toLocaleString()} color={count > 0 ? severity : 'default'} />
                    </Box>
                    <Typography variant="body2" sx={{ fontWeight: 600, color: 'text.primary' }}>
                      {t(`quality.issues.${code}`)}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {t(`quality.issueHints.${code}`, { min: summary.minAnswerLength })}
                    </Typography>
                  </Paper>
                </Grid>
              );
            })}
          </Grid>

          {/* Distribution Charts */}
          <Grid container spacing={3} sx={{ mb: 3 }}>
            <Grid item xs={12} md={6}>
              <Paper elevation={0} sx={{ p: 2.5, borderRadius: 2.5, border: `1px solid ${theme.palette.divider}` }}>
                <Typography variant="h6" sx={{ mb: 2 }}>
                  {t('quality.scoreChartTitle')}
                </Typography>
                <Box sx={{ height: 260 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={scoreChartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke={theme.palette.divider} />
                      <XAxis dataKey="name" tick={{ fill: theme.palette.text.secondary, fontSize: 12 }} />
                      <YAxis allowDecimals={false} tick={{ fill: theme.palette.text.secondary, fontSize: 12 }} />
                      <RechartsTooltip />
                      <Bar dataKey="count" fill={theme.palette.primary.main} radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </Box>
              </Paper>
            </Grid>
            <Grid item xs={12} md={6}>
              <Paper elevation={0} sx={{ p: 2.5, borderRadius: 2.5, border: `1px solid ${theme.palette.divider}` }}>
                <Typography variant="h6" sx={{ mb: 2 }}>
                  {t('quality.labelChartTitle')}
                </Typography>
                <Box sx={{ height: 260 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={labelChartData} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" stroke={theme.palette.divider} />
                      <XAxis
                        type="number"
                        allowDecimals={false}
                        tick={{ fill: theme.palette.text.secondary, fontSize: 12 }}
                      />
                      <YAxis
                        type="category"
                        dataKey="name"
                        width={170}
                        interval={0}
                        tick={{ fill: theme.palette.text.secondary, fontSize: 11 }}
                        tickFormatter={name => (name.length > 26 ? `${name.slice(0, 25)}…` : name)}
                      />
                      <RechartsTooltip />
                      <Bar dataKey="count" fill={theme.palette.secondary.main} radius={[0, 6, 6, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </Box>
              </Paper>
            </Grid>
          </Grid>

          {/* Filter Pills & Paginated Issue Table */}
          <Paper
            elevation={0}
            sx={{ borderRadius: 2.5, border: `1px solid ${theme.palette.divider}`, overflow: 'hidden' }}
          >
            <Box
              sx={{
                p: 2,
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 1.5,
                borderBottom: `1px solid ${theme.palette.divider}`
              }}
            >
              <Typography variant="h6">
                {t('quality.itemsTitle')} ({(data?.pagination?.total || 0).toLocaleString()})
              </Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                {['any_issue', 'blocking', 'ready', 'all'].map(filterKey => (
                  <Chip
                    key={filterKey}
                    label={t(`quality.filters.${filterKey}`)}
                    color={issueFilter === filterKey ? 'primary' : 'default'}
                    variant={issueFilter === filterKey ? 'filled' : 'outlined'}
                    onClick={() => {
                      setPage(1);
                      setIssueFilter(filterKey);
                    }}
                  />
                ))}
              </Box>
            </Box>

            {loading && <LinearProgress />}

            {(data?.items || []).length === 0 ? (
              <Box sx={{ py: 6, textAlign: 'center' }}>
                <CheckCircleOutlineIcon color="success" sx={{ fontSize: 44, mb: 1 }} />
                <Typography variant="h6">{t('quality.noMatchingItems')}</Typography>
              </Box>
            ) : (
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell sx={{ width: '32%' }}>{t('quality.columns.question')}</TableCell>
                      <TableCell sx={{ width: '28%' }}>{t('quality.columns.answer')}</TableCell>
                      <TableCell>{t('quality.columns.issues')}</TableCell>
                      <TableCell align="center">{t('quality.columns.score')}</TableCell>
                      <TableCell align="right">{t('quality.columns.action')}</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {data.items.map(item => (
                      <TableRow key={item.id} hover>
                        <TableCell>
                          <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>
                            {item.questionPreview || '—'}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-word' }}>
                            {item.answerPreview || '—'}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                            {item.issues.length === 0 ? (
                              <Chip size="small" color="success" label={t('quality.filters.ready')} />
                            ) : (
                              item.issues.map(code => {
                                const meta = ISSUE_META.find(m => m.code === code);
                                return (
                                  <Chip
                                    key={code}
                                    size="small"
                                    variant="outlined"
                                    color={meta?.severity || 'default'}
                                    label={t(`quality.issues.${code}`)}
                                  />
                                );
                              })
                            )}
                          </Box>
                        </TableCell>
                        <TableCell align="center">
                          <Typography variant="body2">{item.score > 0 ? item.score : '—'}</Typography>
                        </TableCell>
                        <TableCell align="right">
                          <Button
                            component={Link}
                            href={`/projects/${projectId}/datasets/${item.id}`}
                            size="small"
                            endIcon={<OpenInNewIcon fontSize="small" />}
                          >
                            {t('quality.edit')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            )}

            {data?.pagination && data.pagination.totalPages > 1 && (
              <Box
                sx={{
                  p: 2,
                  display: 'flex',
                  justifyContent: 'center',
                  borderTop: `1px solid ${theme.palette.divider}`
                }}
              >
                <Pagination
                  count={data.pagination.totalPages}
                  page={data.pagination.page}
                  onChange={(_, nextPage) => setPage(nextPage)}
                  color="primary"
                />
              </Box>
            )}
          </Paper>
        </>
      )}
    </Container>
  );
}
