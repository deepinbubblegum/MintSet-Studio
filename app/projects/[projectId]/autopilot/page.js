'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { Alert, Box, Button, CircularProgress, Container, Typography } from '@mui/material';
import AutoFixHighIcon from '@mui/icons-material/AutoFixHigh';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import StartForm from './components/StartForm';
import RunStatus from './components/RunStatus';
import ResultList from './components/ResultList';

const RUNNING = 0;

export default function AutopilotPage() {
  const { t } = useTranslation();
  const { projectId } = useParams();
  const [data, setData] = useState(null);
  const [isFailed, setIsFailed] = useState(false);
  // Changes to ask again: after an action, and every two seconds during a run
  const [reloadKey, setReloadKey] = useState(0);
  const reload = () => setReloadKey(key => key + 1);
  const isRunning = data?.task?.status === RUNNING;

  useEffect(() => {
    let isCurrent = true;
    let timer;
    axios
      .get(`/api/projects/${projectId}/autopilot`)
      .then(res => {
        if (!isCurrent) return;
        setData(res.data);
        setIsFailed(false);
        if (res.data.task?.status === RUNNING) timer = setTimeout(reload, 2000);
      })
      .catch(error => {
        if (!isCurrent) return;
        console.error('Failed to load the autopilot:', error);
        setIsFailed(true);
        timer = setTimeout(reload, 5000);
      });
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [projectId, reloadKey]);

  return (
    <Container maxWidth="lg" sx={{ mt: 4, mb: 8 }}>
      <Box
        sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 2, mb: 3 }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <AutoFixHighIcon color="primary" sx={{ fontSize: 32 }} />
          <Box>
            <Typography variant="h4" component="h1">
              {t('autopilot.menu')}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {t('autopilot.subtitle')}
            </Typography>
          </Box>
        </Box>
        {data?.counts.ready > 0 && (
          <Button
            component={Link}
            href={`/projects/${projectId}/datasets`}
            variant="outlined"
            startIcon={<FileDownloadIcon />}
          >
            {t('autopilot.export')}
          </Button>
        )}
      </Box>

      {isFailed && (
        <Alert severity="error" sx={{ mb: 3 }}>
          {t('autopilot.loadError')}
        </Alert>
      )}
      {!data && !isFailed && (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 12 }}>
          <CircularProgress />
        </Box>
      )}
      {data && (
        <>
          {!isRunning && (
            <StartForm
              projectId={projectId}
              counts={data.counts}
              filesTaskId={data.filesTaskId}
              filesLeft={data.filesLeft}
              hasSearxng={data.hasSearxng}
              onStarted={reload}
            />
          )}
          {data.task && <RunStatus projectId={projectId} task={data.task} onStopped={reload} />}
          {data.counts.total > 0 && <ResultList projectId={projectId} counts={data.counts} onChanged={reload} />}
        </>
      )}
    </Container>
  );
}
