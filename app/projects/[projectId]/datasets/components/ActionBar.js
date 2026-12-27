'use client';

import { Box, Button } from '@mui/material';
import AssessmentIcon from '@mui/icons-material/Assessment';
import HealthAndSafetyIcon from '@mui/icons-material/HealthAndSafety';
import AutoFixHighIcon from '@mui/icons-material/AutoFixHigh';
import FileUploadIcon from '@mui/icons-material/FileUpload';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import { useTranslation } from 'react-i18next';

const ActionBar = ({
  onBatchEvaluate,
  onOpenQuality,
  onOpenAutopilot,
  onImport,
  onExport,
  batchEvaluating = false
}) => {
  const { t } = useTranslation();

  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
      <Button variant="outlined" startIcon={<AutoFixHighIcon />} sx={{ borderRadius: 2 }} onClick={onOpenAutopilot}>
        {t('autopilot.menu')}
      </Button>
      {onOpenQuality && (
        <Button variant="outlined" startIcon={<HealthAndSafetyIcon />} sx={{ borderRadius: 2 }} onClick={onOpenQuality}>
          {t('quality.openButton')}
        </Button>
      )}
      <Button
        variant="outlined"
        startIcon={<AssessmentIcon />}
        sx={{ borderRadius: 2 }}
        onClick={onBatchEvaluate}
        disabled={batchEvaluating}
      >
        {batchEvaluating ? t('datasets.evaluating', '评估中...') : t('datasets.batchEvaluate', '批量评估')}
      </Button>
      <Button variant="outlined" startIcon={<FileUploadIcon />} sx={{ borderRadius: 2 }} onClick={onImport}>
        {t('import.title', '导入')}
      </Button>
      <Button variant="outlined" startIcon={<FileDownloadIcon />} sx={{ borderRadius: 2 }} onClick={onExport}>
        {t('export.title')}
      </Button>
    </Box>
  );
};

export default ActionBar;
