'use client';

import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { toast } from 'sonner';
import { Alert, Box, Button, LinearProgress, Paper, Stack, Typography } from '@mui/material';
import StopIcon from '@mui/icons-material/Stop';
import TaskStatusChip from '@/components/tasks/TaskStatusChip';
import { hasPassedExam } from '@/lib/util/autopilot';
import { parseObject } from '@/lib/util/parse-object';

const RUNNING = 0;
const FAILED = 2;
/** What a run with files does before it judges */
const MAKING = ['search', 'read', 'wait', 'split', 'tree', 'questions', 'answers'];

export default function RunStatus({ projectId, task, onStopped }) {
  const { t } = useTranslation();
  const detail = parseObject(task.detail);
  const {
    step,
    calls = 0,
    exam,
    passed = 0,
    rejected = 0,
    failed = 0,
    stoppedBy,
    lastError,
    judgedByWriter,
    picked,
    standIns = 0,
    fileIds,
    web,
    blocks,
    questions,
    duplicates,
    answers,
    unreadable = [],
    tree,
    notMade = 0,
    makeError
  } = detail;
  const { modelName } = parseObject(task.modelInfo);
  const isRunning = task.status === RUNNING;
  const isExamFailed = exam?.planted > 0 && !hasPassedExam(exam);
  // The first step is only saved once the run has begun
  const making = isRunning && fileIds && (!step || MAKING.includes(step)) ? step || (web ? 'search' : 'wait') : null;
  const isExamining = isRunning && !making && step !== 'review';
  const { completedCount, totalCount } = task;
  const [done, all] =
    making === 'read'
      ? [fileIds.length, web.maxPages]
      : making === 'questions'
        ? [blocks?.done, blocks?.total]
        : making === 'answers'
          ? [answers, questions]
          : making || isExamining
            ? [0, 0]
            : [completedCount, totalCount];

  const handleStop = async () => {
    if (!confirm(t('tasks.confirmAbort'))) return;
    try {
      await axios.patch(`/api/projects/${projectId}/tasks/${task.id}`, { status: 3 });
      onStopped();
    } catch (error) {
      console.error('Failed to stop the autopilot:', error);
      toast.error(t('tasks.abortFailed'));
    }
  };

  return (
    <Paper variant="outlined" sx={{ p: 3, mb: 3, borderRadius: 3 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2 }}>
        <Typography variant="h6">
          {!isRunning
            ? t('autopilot.lastRun')
            : making
              ? t(`autopilot.making.${making}`)
              : step === 'pick'
                ? t('autopilot.stepPick')
                : isExamining
                  ? t('autopilot.stepExam')
                  : t('autopilot.stepReview')}
        </Typography>
        {!isRunning && <TaskStatusChip status={task.status} />}
        <Typography color="text.secondary" sx={{ flexGrow: 1 }}>
          {!making && `${completedCount.toLocaleString()} / ${totalCount.toLocaleString()} · `}
          {t('autopilot.usedCalls', { used: calls.toLocaleString() })}
        </Typography>
        {isRunning && (
          <Button color="error" variant="outlined" startIcon={<StopIcon />} onClick={handleStop}>
            {t('autopilot.stop')}
          </Button>
        )}
      </Box>
      {isRunning && (
        <LinearProgress
          sx={{ mt: 2 }}
          variant={all ? 'determinate' : 'indeterminate'}
          value={all ? (done / all) * 100 : 0}
        />
      )}
      {fileIds && (
        <Box sx={{ mt: 2 }}>
          {web && (
            <Typography variant="body2">
              {t('autopilot.web.found', { topic: web.topic, total: fileIds.length, max: web.maxPages })}
            </Typography>
          )}
          {web && web.unreadable + web.offTopic + web.failed > 0 && (
            <Typography variant="body2">
              {t('autopilot.web.skipped', {
                unreadable: web.unreadable,
                offTopic: web.offTopic,
                failed: web.failed
              })}
            </Typography>
          )}
          {blocks && (
            <Typography variant="body2">
              {t('autopilot.made.blocks', { done: blocks.done.toLocaleString(), total: blocks.total.toLocaleString() })}
            </Typography>
          )}
          {questions >= 0 && (
            <Typography variant="body2">
              {t('autopilot.made.questions', {
                total: questions.toLocaleString(),
                duplicates: (duplicates ?? 0).toLocaleString()
              })}
            </Typography>
          )}
          {answers >= 0 && (
            <Typography variant="body2">
              {t('autopilot.made.answers', { done: answers.toLocaleString(), total: questions.toLocaleString() })}
            </Typography>
          )}
        </Box>
      )}

      <Stack spacing={1} sx={{ mt: 2 }}>
        {web?.source === 'wikipedia' && <Alert severity="info">{t('autopilot.web.usedWikipedia')}</Alert>}
        {web?.searchError && task.status !== FAILED && (
          <Alert severity="warning">{t('autopilot.web.searchError', { reason: web.searchError })}</Alert>
        )}
        {web?.crawlError && (
          <Alert severity="warning">{t('autopilot.web.crawlError', { reason: web.crawlError })}</Alert>
        )}
        {unreadable.length > 0 && task.status !== FAILED && (
          <Alert severity="warning">
            {t('autopilot.unreadable', { files: unreadable.map(({ name }) => name).join(', ') })}
          </Alert>
        )}
        {tree === 'failed' && <Alert severity="warning">{t('autopilot.treeFailed')}</Alert>}
        {task.status !== FAILED && notMade > 0 && (
          <Alert severity="warning">
            {t('autopilot.notMade', { total: notMade.toLocaleString(), reason: makeError })}
          </Alert>
        )}
        {picked?.judges.length > 0 && (
          <Alert severity="info">
            {t('autopilot.picked', { judges: picked.judges.join(', '), writer: picked.writer || modelName })}
          </Alert>
        )}
        {picked?.judges.length === 0 && (
          <Alert severity="warning">{t('autopilot.pickedNone', { name: modelName })}</Alert>
        )}
        {standIns > 0 && (
          <Alert severity="warning">
            {t('autopilot.standIns', { total: standIns.toLocaleString(), name: modelName })}
          </Alert>
        )}
        {exam?.planted > 0 && (
          <Alert severity={isExamFailed ? 'error' : 'info'}>
            {t('autopilot.exam', exam)} {isExamFailed && t('autopilot.examFailed')}
          </Alert>
        )}
        {exam?.isSkipped && <Alert severity="info">{t('autopilot.examSkipped')}</Alert>}
        {judgedByWriter && !picked && <Alert severity="info">{t('autopilot.judgedByWriter')}</Alert>}
        {stoppedBy === 'limit' && (
          <Alert severity="warning">{t(fileIds ? 'autopilot.stoppedByLimitFiles' : 'autopilot.stoppedByLimit')}</Alert>
        )}
        {task.status === FAILED && !isExamFailed && (
          <Alert severity="error">
            {t('autopilot.runFailed', { reason: task.note.replace(/^Processing failed: /, '') })}
          </Alert>
        )}
        {task.status !== FAILED && failed > 0 && (
          <Alert severity="warning">{t('autopilot.someFailed', { failed, reason: lastError })}</Alert>
        )}
        {rejected > passed && <Alert severity="warning">{t('autopilot.manyRejected')}</Alert>}
        {passed > 0 && <Alert severity="info">{t('autopilot.caution')}</Alert>}
      </Stack>
    </Paper>
  );
}
