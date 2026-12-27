'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { toast } from 'sonner';
import {
  Alert,
  Box,
  Button,
  Divider,
  Grid,
  LinearProgress,
  Pagination,
  Paper,
  Stack,
  Tab,
  Tabs,
  Typography
} from '@mui/material';

const VIEWS = ['passed', 'fixed', 'rejected', 'unreviewed'];
/** What the rules found is a code. Everything else is what a judge wrote */
const CODES = ['empty_answer', 'text_artifact', 'invalid_json', 'exact_duplicate'];

function Texts({ answer, cot }) {
  return (
    <Typography variant="body2" component="div" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {cot && <Box sx={{ color: 'text.secondary', mb: 1 }}>{cot}</Box>}
      {answer}
    </Typography>
  );
}

function Item({ projectId, item, onChanged }) {
  const { t } = useTranslation();
  const [isCompared, setIsCompared] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const { id, question, answer, cot, reason, judges, original, confirmed } = item;

  const save = async request => {
    setIsSaving(true);
    try {
      await request();
      onChanged();
    } catch (error) {
      console.error('Failed to change the dataset:', error);
      const isChanged = error.response?.status === 409;
      toast.error(t(isChanged ? 'autopilot.changedMeanwhile' : 'autopilot.actionError'));
      if (isChanged) onChanged();
    } finally {
      setIsSaving(false);
    }
  };
  const use = () =>
    axios.patch(`/api/projects/${projectId}/datasets?id=${id}`, { confirmed: true, shown: { question, answer, cot } });
  const restore = () => axios.post(`/api/projects/${projectId}/autopilot/restore`, { datasetId: id });

  return (
    <Box sx={{ py: 2 }}>
      <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{question}</Typography>
      {isCompared ? (
        <Grid container spacing={2} sx={{ mt: 0 }}>
          {[
            ['before', original],
            ['after', { answer, cot }]
          ].map(([name, texts]) => (
            <Grid item xs={12} md={6} key={name}>
              <Typography variant="caption" color="text.secondary">
                {t(`autopilot.${name}`)}
              </Typography>
              <Texts {...texts} />
            </Grid>
          ))}
        </Grid>
      ) : (
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{
            overflow: 'hidden',
            display: '-webkit-box',
            WebkitLineClamp: 3,
            WebkitBoxOrient: 'vertical',
            overflowWrap: 'anywhere'
          }}
        >
          {answer}
        </Typography>
      )}
      {reason && (
        <Typography variant="body2" color="error" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
          {t('autopilot.reason', {
            reason: CODES.includes(reason) ? t(`quality.issues.${reason}`) : reason
          })}
        </Typography>
      )}
      {judges.length > 0 && (
        <Typography variant="caption" color="text.secondary" component="div">
          {t('autopilot.judges', { names: judges.join(', ') })}
        </Typography>
      )}
      <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {original && (
          <Button size="small" aria-expanded={isCompared} onClick={() => setIsCompared(!isCompared)}>
            {t('autopilot.compare')}
          </Button>
        )}
        {original && isCompared && (
          <Button size="small" disabled={isSaving} onClick={() => save(restore)}>
            {t('autopilot.restore')}
          </Button>
        )}
        {confirmed ? (
          <Button size="small" disabled>
            {t('datasets.confirmed')}
          </Button>
        ) : (
          <Button size="small" disabled={isSaving} onClick={() => save(use)}>
            {t('autopilot.use')}
          </Button>
        )}
        <Button size="small" component={Link} href={`/projects/${projectId}/datasets/${id}`}>
          {t('quality.edit')}
        </Button>
      </Box>
    </Box>
  );
}

export default function ResultList({ projectId, counts, onChanged }) {
  const { t } = useTranslation();
  const [view, setView] = useState('passed');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null);
  const [isFailed, setIsFailed] = useState(false);
  // The list changes when a count does. An action on this page always asks again
  const [reloadKey, setReloadKey] = useState(0);
  const version = VIEWS.map(name => counts[name]).join();

  useEffect(() => {
    // An answer for a view that is no longer chosen must not replace the list
    let isCurrent = true;
    axios
      .get(`/api/projects/${projectId}/autopilot/items`, { params: { view, page } })
      .then(res => {
        if (!isCurrent) return;
        setIsFailed(false);
        // The last one of the last page can be gone
        if (page > Math.max(1, res.data.totalPages)) return setPage(Math.max(1, res.data.totalPages));
        setResult({ ...res.data, view });
      })
      .catch(error => {
        if (!isCurrent) return;
        console.error('Failed to load the datasets of the autopilot:', error);
        setIsFailed(true);
      });
    return () => {
      isCurrent = false;
    };
  }, [projectId, view, page, version, reloadKey]);

  const shown = result?.view === view ? result : null;

  return (
    <Paper variant="outlined" sx={{ borderRadius: 3 }}>
      <Tabs
        value={view}
        onChange={(_, next) => {
          setView(next);
          setPage(1);
        }}
        variant="scrollable"
        allowScrollButtonsMobile
      >
        {VIEWS.map(name => (
          <Tab
            key={name}
            value={name}
            label={`${t(`autopilot.views.${name}`)} (${counts[name].toLocaleString()})`}
            sx={{ textTransform: 'none' }}
          />
        ))}
      </Tabs>
      <Divider />
      <Box sx={{ px: 3, py: 1 }}>
        {isFailed && <Alert severity="error">{t('autopilot.loadError')}</Alert>}
        {!shown && !isFailed && <LinearProgress sx={{ my: 4 }} />}
        {shown?.items.length === 0 && (
          <Typography color="text.secondary" sx={{ py: 4, textAlign: 'center' }}>
            {t('autopilot.empty')}
          </Typography>
        )}
        <Stack divider={<Divider />}>
          {shown?.items.map(item => (
            <Item
              key={item.id}
              projectId={projectId}
              item={item}
              onChanged={() => {
                setReloadKey(key => key + 1);
                onChanged();
              }}
            />
          ))}
        </Stack>
        {shown?.totalPages > 1 && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
            <Pagination count={shown.totalPages} page={shown.page} onChange={(_, next) => setPage(next)} />
          </Box>
        )}
      </Box>
    </Paper>
  );
}
