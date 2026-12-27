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
  Typography
} from '@mui/material';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import { modelConfigListAtom, selectedModelInfoAtom } from '@/lib/store';
import { estimateCalls, isRouter, MAX_CALLS } from '@/lib/util/autopilot';
import { isModelReady } from '@/lib/util/model';

export default function StartForm({ projectId, counts, onStarted }) {
  const { t, i18n } = useTranslation();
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

  const total = counts.unreviewed + (includeRejected ? counts.rejected : 0);
  const { min, max, suggested, lowestLimit } = estimateCalls(total, judgeIds.length);
  const maxCalls = limitText === null ? suggested : Number(limitText);
  const isLimitOk = Number.isInteger(maxCalls) && maxCalls >= lowestLimit && maxCalls <= MAX_CALLS;

  const handleStart = async () => {
    setIsStarting(true);
    try {
      const run = {
        writerId: isAutomatic ? router.id : idOf('writer'),
        judgeIds,
        maxCalls,
        includeRejected,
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

      {counts.rejected > 0 && (
        <FormControlLabel
          sx={{ mt: 1 }}
          control={<Checkbox checked={includeRejected} onChange={event => setIncludeRejected(event.target.checked)} />}
          label={t('autopilot.includeRejected', { total: counts.rejected.toLocaleString() })}
        />
      )}
      {total === 0 ? (
        <Typography color="text.secondary" sx={{ mt: 2 }}>
          {t('autopilot.nothingToJudge')}
        </Typography>
      ) : (
        <Box sx={{ mt: 2, display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 2 }}>
          <Box sx={{ flexGrow: 1 }}>
            <Typography variant="h6">{t('autopilot.toJudge', { total: total.toLocaleString() })}</Typography>
            <Typography variant="body2" color="text.secondary">
              {t('autopilot.estimate', { min: min.toLocaleString(), max: max.toLocaleString() })}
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
            disabled={isStarting || !isLimitOk}
            onClick={handleStart}
          >
            {t('autopilot.start')}
          </Button>
        </Box>
      )}
    </Paper>
  );
}
