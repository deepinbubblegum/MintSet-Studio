'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Box,
  Button,
  Typography,
  Slider,
  Checkbox,
  Chip,
  Paper,
  CircularProgress,
  Alert,
  FormControlLabel,
  Pagination,
  Switch
} from '@mui/material';
import FindReplaceIcon from '@mui/icons-material/FindReplace';
import DeleteIcon from '@mui/icons-material/Delete';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { toast } from 'sonner';
import { reportGoneItems, without } from '@/lib/util/gone-items';

const GROUPS_PER_PAGE = 20;

const suggestedIds = groups =>
  new Set(groups.flatMap(({ items }) => items.filter(item => item.suggested).map(({ id }) => id)));

export default function DuplicateQuestionsDialog({ open, onClose, projectId, onDeleted }) {
  const { t } = useTranslation();
  const [threshold, setThreshold] = useState(0.75);
  const [includeImages, setIncludeImages] = useState(false);
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [result, setResult] = useState(null);
  const [page, setPage] = useState(1);
  const [selectedToDelete, setSelectedToDelete] = useState(new Set());

  const scanDuplicates = useCallback(
    async (targetThreshold, targetIncludeImages) => {
      setLoading(true);
      try {
        const res = await axios.get(`/api/projects/${projectId}/questions/duplicates`, {
          params: {
            threshold: targetThreshold,
            includeImages: targetIncludeImages ? 'true' : 'false'
          }
        });
        const data = res.data;
        setResult(data);

        setPage(1);
        setSelectedToDelete(suggestedIds(data.groups));
      } catch (error) {
        console.error('Failed to scan duplicate questions:', error);
        toast.error(error.response?.data?.error || t('questions.duplicates.scanError'));
      } finally {
        setLoading(false);
      }
    },
    [projectId, t]
  );

  useEffect(() => {
    if (open) {
      scanDuplicates(threshold, includeImages);
    }
  }, [open]);

  const toggleItem = id => {
    setSelectedToDelete(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectSuggested = () => {
    setSelectedToDelete(suggestedIds(result.groups));
  };

  const handleClearSelection = () => {
    setSelectedToDelete(new Set());
  };

  const firstGroup = (page - 1) * GROUPS_PER_PAGE;

  const allSelectedInAnyGroup = (result?.groups || []).some(
    group => group.items.length > 0 && group.items.every(item => selectedToDelete.has(item.id))
  );

  const selectedAnsweredCount = (result?.groups || []).reduce(
    (sum, group) => sum + group.items.filter(item => item.answered && selectedToDelete.has(item.id)).length,
    0
  );

  const handleConfirmDelete = async () => {
    if (selectedToDelete.size === 0) return;
    setDeleting(true);
    try {
      await axios.delete(`/api/projects/${projectId}/questions/batch-delete`, {
        data: { questionIds: Array.from(selectedToDelete) }
      });
      toast.success(t('questions.duplicates.deleteSuccess', { count: selectedToDelete.size }));
      setConfirmOpen(false);
      onDeleted?.(Array.from(selectedToDelete));
      onClose();
    } catch (error) {
      // Somebody else deleted some of them: take those out, so that the others can still be deleted
      const gone = reportGoneItems(error.response?.data, t);
      if (gone.length > 0) {
        setConfirmOpen(false);
        setSelectedToDelete(prev => new Set(without(gone)([...prev])));
        setResult(prev => ({
          ...prev,
          groups: prev.groups.map(group => ({ ...group, items: group.items.filter(({ id }) => !gone.includes(id)) }))
        }));
        onDeleted?.(gone);
        return;
      }
      console.error('Failed to delete duplicate questions:', error);
      toast.error(error.response?.data?.error || t('questions.duplicates.deleteError'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Dialog open={open} onClose={deleting ? undefined : onClose} maxWidth="md" fullWidth>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <FindReplaceIcon color="primary" />
          {t('questions.duplicates.title')}
        </DialogTitle>

        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {t('questions.duplicates.description')}
          </Typography>

          {/* Controls */}
          <Box
            sx={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 3,
              p: 2,
              mb: 2,
              borderRadius: 2,
              bgcolor: 'background.subtle'
            }}
          >
            <Box sx={{ flex: '1 1 240px', minWidth: 220 }}>
              <Typography variant="caption" color="text.secondary" display="block" gutterBottom>
                {t('questions.duplicates.thresholdLabel', { value: Math.round(threshold * 100) })}
              </Typography>
              <Slider
                value={threshold}
                min={0.5}
                max={0.95}
                step={0.05}
                size="small"
                valueLabelDisplay="auto"
                valueLabelFormat={v => `${Math.round(v * 100)}%`}
                onChange={(_, value) => setThreshold(value)}
                disabled={loading || deleting}
              />
            </Box>

            <FormControlLabel
              control={
                <Switch
                  checked={includeImages}
                  onChange={e => setIncludeImages(e.target.checked)}
                  size="small"
                  disabled={loading || deleting}
                />
              }
              label={<Typography variant="body2">{t('questions.duplicates.includeImages')}</Typography>}
            />

            <Button
              variant="outlined"
              size="small"
              onClick={() => scanDuplicates(threshold, includeImages)}
              disabled={loading || deleting}
            >
              {t('questions.duplicates.rescan')}
            </Button>
          </Box>

          {/* Loading */}
          {loading && (
            <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', py: 6, gap: 2 }}>
              <CircularProgress />
              <Typography variant="body2" color="text.secondary">
                {t('questions.duplicates.scanning')}
              </Typography>
            </Box>
          )}

          {/* Empty state */}
          {!loading && result && result.groupCount === 0 && (
            <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', py: 6, gap: 1 }}>
              <CheckCircleOutlineIcon color="success" sx={{ fontSize: 48 }} />
              <Typography variant="h6">{t('questions.duplicates.noneFound')}</Typography>
              <Typography variant="body2" color="text.secondary">
                {t('questions.duplicates.noneFoundHint', {
                  total: result.totalScanned,
                  threshold: Math.round(result.threshold * 100)
                })}
              </Typography>
            </Box>
          )}

          {/* Groups list */}
          {!loading && result && result.groupCount > 0 && (
            <Box>
              <Box
                sx={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 1,
                  mb: 2
                }}
              >
                <Typography variant="body2" sx={{ fontWeight: 500 }}>
                  {t('questions.duplicates.summary', {
                    groups: result.groupCount,
                    duplicates: result.duplicateCount,
                    total: result.totalScanned
                  })}
                </Typography>
                <Box sx={{ display: 'flex', gap: 1 }}>
                  <Button size="small" onClick={handleSelectSuggested}>
                    {t('questions.duplicates.selectSuggested')}
                  </Button>
                  <Button size="small" onClick={handleClearSelection}>
                    {t('questions.duplicates.clearSelection')}
                  </Button>
                </Box>
              </Box>

              {selectedAnsweredCount > 0 && (
                <Alert severity="warning" sx={{ mb: 1.5 }}>
                  {t('questions.duplicates.answeredWarning', { count: selectedAnsweredCount })}
                </Alert>
              )}

              {allSelectedInAnyGroup && (
                <Alert severity="warning" sx={{ mb: 2 }}>
                  {t('questions.duplicates.allInGroupWarning')}
                </Alert>
              )}

              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {result.groups.slice(firstGroup, firstGroup + GROUPS_PER_PAGE).map((group, groupIndex) => (
                  <Paper key={group.id} variant="outlined" sx={{ p: 1.5, borderRadius: 2 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1, px: 1 }}>
                      <Typography variant="caption" sx={{ fontWeight: 600, color: 'text.secondary' }}>
                        {t('questions.duplicates.groupTitle', {
                          index: firstGroup + groupIndex + 1,
                          count: group.items.length
                        })}
                      </Typography>
                      <Chip
                        size="small"
                        label={t('questions.duplicates.similarityBadge', {
                          value: Math.round(group.maxSimilarity * 100)
                        })}
                        color={group.maxSimilarity >= 0.95 ? 'error' : 'warning'}
                        variant="outlined"
                      />
                    </Box>

                    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                      {group.items.map(item => {
                        const isKeep = item.id === group.id;
                        const checked = selectedToDelete.has(item.id);
                        return (
                          <Box
                            key={item.id}
                            onClick={() => toggleItem(item.id)}
                            sx={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: 1,
                              p: 1,
                              borderRadius: 1.5,
                              cursor: 'pointer',
                              bgcolor: checked ? 'action.selected' : 'transparent',
                              '&:hover': { bgcolor: 'action.hover' }
                            }}
                          >
                            <Checkbox
                              checked={checked}
                              size="small"
                              sx={{ mt: -0.5 }}
                              inputProps={{ 'aria-label': item.question }}
                            />
                            <Box sx={{ flex: 1, minWidth: 0 }}>
                              <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>
                                {item.question}
                              </Typography>
                              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 0.75 }}>
                                {isKeep && (
                                  <Chip
                                    size="small"
                                    color="success"
                                    label={t('questions.duplicates.recommendedKeep')}
                                  />
                                )}
                                {item.answered && (
                                  <Chip
                                    size="small"
                                    variant="outlined"
                                    color="primary"
                                    label={t('questions.duplicates.answered')}
                                  />
                                )}
                                {item.label && <Chip size="small" variant="outlined" label={item.label} />}
                                {item.chunk?.name && <Chip size="small" variant="outlined" label={item.chunk.name} />}
                              </Box>
                            </Box>
                          </Box>
                        );
                      })}
                    </Box>
                  </Paper>
                ))}
              </Box>

              {result.groups.length > GROUPS_PER_PAGE && (
                <Pagination
                  count={Math.ceil(result.groups.length / GROUPS_PER_PAGE)}
                  page={page}
                  onChange={(_, value) => setPage(value)}
                  sx={{ display: 'flex', justifyContent: 'center', mt: 2 }}
                />
              )}
            </Box>
          )}
        </DialogContent>

        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button onClick={onClose} disabled={deleting}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="contained"
            color="error"
            startIcon={<DeleteIcon />}
            disabled={loading || deleting || selectedToDelete.size === 0}
            onClick={() => setConfirmOpen(true)}
          >
            {t('questions.duplicates.deleteSelected', { count: selectedToDelete.size })}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={confirmOpen} onClose={deleting ? undefined : () => setConfirmOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>{t('questions.duplicates.confirmTitle')}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: selectedAnsweredCount > 0 ? 2 : 0 }}>
            {t('questions.duplicates.confirmMessage', { count: selectedToDelete.size })}
          </Typography>
          {selectedAnsweredCount > 0 && (
            <Alert severity="warning">
              {t('questions.duplicates.answeredWarning', { count: selectedAnsweredCount })}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button onClick={() => setConfirmOpen(false)} disabled={deleting}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="contained"
            color="error"
            startIcon={deleting ? <CircularProgress size={16} color="inherit" /> : <DeleteIcon />}
            disabled={deleting}
            onClick={handleConfirmDelete}
          >
            {t('questions.duplicates.confirmButton')}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
