'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { toast } from 'sonner';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  Grid,
  MenuItem,
  Paper,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import UploadArea from '@/components/text-split/components/UploadArea';
import { fileApi } from '@/lib/api';
import { checkFiles, getContent } from '@/lib/file/file-process';
import { modelConfigListAtom, selectedModelInfoAtom } from '@/lib/store';
import { estimateCalls, FILE_CALLS, isRouter, MAX_CALLS, MIN_FILE_CALLS } from '@/lib/util/autopilot';
import { isModelReady } from '@/lib/util/model';

/** What a run works on: files that are chosen here, the files of the last run, or the datasets of the project */
const [NEW, REST, DATASETS] = ['new', 'rest', 'datasets'];

export default function StartForm({ projectId, counts, filesTaskId, filesLeft, onStarted }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const [chosenSource, setChosenSource] = useState(null);
  const [files, setFiles] = useState([]);
  // Their ids once they are uploaded: a start that is refused must not upload them again
  const [uploadedIds] = useState(() => new Map());
  const models = useAtomValue(modelConfigListAtom).filter(isModelReady);
  const selected = useAtomValue(selectedModelInfoAtom);
  // Only what the person chose. The rest follows the models, which load later than this form
  const [chosen, setChosen] = useState({});
  const [isAutomaticChosen, setIsAutomaticChosen] = useState(null);
  const [includeRejected, setIncludeRejected] = useState(false);
  const [limitText, setLimitText] = useState(null);
  const [isStarting, setIsStarting] = useState(false);

  // A model like "auto" stands for all that its server has, and the autopilot chooses among those
  const router = models.find(isRouter);
  const isAutomatic = Boolean(router) && (isAutomaticChosen ?? models.length < 3);

  const has = id => models.some(model => model.id === id);
  const first = has(selected?.id) ? selected.id : models[0]?.id;
  const others = models.map(({ id }) => id).filter(id => id !== first);
  const defaults = { writer: first, judge1: others[0] ?? first, judge2: others[1] ?? others[0] ?? first };
  const roles = isAutomatic ? [] : models.length > 1 ? ['writer', 'judge1', 'judge2'] : ['writer'];
  const idOf = role => (has(chosen[role]) ? chosen[role] : defaults[role]) ?? '';
  const judgeIds = isAutomatic ? [] : models.length > 1 ? [idOf('judge1'), idOf('judge2')] : [idOf('writer')];

  const hasRest = Object.values(filesLeft ?? {}).some(count => count > 0);
  const sources = [NEW, ...(hasRest ? [REST] : []), ...(counts.total > 0 ? [DATASETS] : [])];
  const source = sources.includes(chosenSource)
    ? chosenSource
    : hasRest
      ? REST
      : counts.unreviewed > 0
        ? DATASETS
        : NEW;
  const isForDatasets = source === DATASETS;

  const total = counts.unreviewed + (includeRejected ? counts.rejected : 0);
  const estimate = estimateCalls(total, judgeIds.length);
  const { min, max } = estimate;
  const { suggested, lowestLimit } = isForDatasets ? estimate : { suggested: FILE_CALLS, lowestLimit: MIN_FILE_CALLS };
  const maxCalls = limitText === null ? suggested : Number(limitText);
  const isLimitOk = Number.isInteger(maxCalls) && maxCalls >= lowestLimit && maxCalls <= MAX_CALLS;

  const chooseSource = (event, value) => {
    // Null when the chosen one is clicked again
    if (!value) return;
    setChosenSource(value);
    setLimitText(null);
  };

  const addFiles = event => {
    const { valid, tooLarge, unsupported } = checkFiles(Array.from(event.target.files));
    const namesOf = list => list.map(({ name }) => name).join(', ');
    if (tooLarge.length > 0) toast.error(t('textSplit.filesTooLarge', { files: namesOf(tooLarge) }));
    if (unsupported.length > 0) toast.error(t('textSplit.unsupportedFormat', { files: namesOf(unsupported) }));
    setFiles(before => [...before, ...valid.filter(({ name }) => !before.some(file => file.name === name))]);
    // So that a file which was removed can be chosen again
    event.target.value = '';
  };

  /** @returns {Promise<boolean>} false when one failed, which was told then */
  const uploadFiles = async () => {
    let isComplete = true;
    for (const file of files.filter(file => !uploadedIds.has(file))) {
      try {
        const { fileContent, fileName } = await getContent(file, t);
        const { fileId } = await fileApi.uploadFile({ projectId, fileContent, fileName, t });
        uploadedIds.set(file, fileId);
      } catch (error) {
        isComplete = false;
        toast.error(`${file.name}: ${error.message}`, { duration: 8000 });
      }
    }
    return isComplete;
  };

  const handleStart = async () => {
    setIsStarting(true);
    try {
      if (source === NEW && !(await uploadFiles())) return;
      const run = {
        writerId: isAutomatic ? router.id : idOf('writer'),
        judgeIds,
        maxCalls,
        ...(isForDatasets && { includeRejected }),
        ...(source === NEW && { fileIds: files.map(file => uploadedIds.get(file)) }),
        ...(source === REST && { continueTaskId: filesTaskId }),
        language: i18n.language
      };
      await axios.post(`/api/projects/${projectId}/autopilot`, run);
      onStarted();
    } catch (error) {
      console.error('Failed to start the autopilot:', error);
      toast.error(error.response?.data?.error || t('autopilot.startError'));
    } finally {
      setIsStarting(false);
    }
  };

  if (models.length === 0)
    return (
      <Alert
        severity="warning"
        sx={{ mb: 3 }}
        action={
          <Button component={Link} href={`/projects/${projectId}/settings?tab=model`} color="inherit" size="small">
            {t('autopilot.modelSettings')}
          </Button>
        }
      >
        {t('autopilot.noModel')}
      </Alert>
    );

  return (
    <Paper variant="outlined" sx={{ p: 3, mb: 3, borderRadius: 3 }}>
      {sources.length > 1 && (
        <ToggleButtonGroup
          exclusive
          size="small"
          color="primary"
          value={source}
          onChange={chooseSource}
          disabled={isStarting}
          aria-label={t('autopilot.source')}
          sx={{ mb: 2, flexWrap: 'wrap' }}
        >
          {sources.map(value => (
            <ToggleButton key={value} value={value} sx={{ textTransform: 'none' }}>
              {t(`autopilot.sources.${value}`)}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      )}
      {source === NEW && (
        <Box sx={{ mb: 2 }}>
          <UploadArea
            theme={theme}
            files={files}
            uploading={isStarting}
            uploadedFiles={{ total: 0 }}
            onFileSelect={addFiles}
            onRemoveFile={index => setFiles(files.filter((_, i) => i !== index))}
            selectedModel={models[0]}
          />
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            {t('autopilot.filesHelp')}
          </Typography>
        </Box>
      )}
      {source === REST && (
        <Box sx={{ mb: 2 }}>
          {Object.entries(filesLeft)
            .filter(([, count]) => count > 0)
            .map(([name, count]) => (
              <Typography key={name}>{t(`autopilot.left.${name}`, { total: count.toLocaleString() })}</Typography>
            ))}
        </Box>
      )}
      {router && (
        <FormControlLabel
          sx={{ mb: isAutomatic ? 0 : 2 }}
          control={<Checkbox checked={isAutomatic} onChange={event => setIsAutomaticChosen(event.target.checked)} />}
          label={t('autopilot.automatic')}
        />
      )}
      {isAutomatic && (
        <Typography variant="body2" color="text.secondary">
          {t('autopilot.automaticHelp', { name: router.modelName || router.modelId })}
        </Typography>
      )}
      <Grid container spacing={2}>
        {roles.map(role => (
          <Grid item xs={12} sm={4} key={role}>
            <TextField
              select
              fullWidth
              size="small"
              label={t(`autopilot.${role}`)}
              value={idOf(role)}
              onChange={event => setChosen({ ...chosen, [role]: event.target.value })}
            >
              {models.map(model => (
                <MenuItem key={model.id} value={model.id}>
                  {model.modelName || model.modelId} ({model.providerName})
                </MenuItem>
              ))}
            </TextField>
          </Grid>
        ))}
      </Grid>
      {isAutomatic ? null : models.length === 1 ? (
        <Alert severity="warning" sx={{ mt: 2 }}>
          {t('autopilot.oneModel')}
        </Alert>
      ) : (
        new Set(roles.map(idOf)).size < roles.length && (
          <Alert severity="warning" sx={{ mt: 2 }}>
            {t('autopilot.sameModel')}
          </Alert>
        )
      )}

      {isForDatasets && counts.rejected > 0 && (
        <FormControlLabel
          sx={{ mt: 1 }}
          control={<Checkbox checked={includeRejected} onChange={event => setIncludeRejected(event.target.checked)} />}
          label={t('autopilot.includeRejected', { total: counts.rejected.toLocaleString() })}
        />
      )}
      {isForDatasets && total === 0 ? (
        <Typography color="text.secondary" sx={{ mt: 2 }}>
          {t('autopilot.nothingToJudge')}
        </Typography>
      ) : (
        <Box sx={{ mt: 2, display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 2 }}>
          <Box sx={{ flexGrow: 1 }}>
            {isForDatasets && (
              <Typography variant="h6">{t('autopilot.toJudge', { total: total.toLocaleString() })}</Typography>
            )}
            <Typography variant="body2" color="text.secondary">
              {isForDatasets
                ? t('autopilot.estimate', { min: min.toLocaleString(), max: max.toLocaleString() })
                : t('autopilot.limitHelp')}
            </Typography>
          </Box>
          <TextField
            size="small"
            type="number"
            label={t('autopilot.maxCalls')}
            value={limitText ?? suggested}
            onChange={event => setLimitText(event.target.value)}
            error={!isLimitOk}
            helperText={
              !isLimitOk &&
              t('autopilot.maxCallsError', { min: lowestLimit.toLocaleString(), max: MAX_CALLS.toLocaleString() })
            }
            sx={{ width: 260 }}
          />
          <Button
            variant="contained"
            startIcon={<PlayArrowIcon />}
            disabled={isStarting || !isLimitOk || (source === NEW && files.length === 0)}
            onClick={handleStart}
          >
            {isStarting && source === NEW
              ? t('autopilot.uploading')
              : t(source === REST ? 'autopilot.continue' : 'autopilot.start')}
          </Button>
        </Box>
      )}
    </Paper>
  );
}
