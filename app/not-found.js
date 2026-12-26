'use client';

import { Box, Button, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';

/** Also what the middleware shows for a project of somebody else, so the text is the same for a missing one. */
export default function NotFound() {
  const { t } = useTranslation();
  return (
    <Box
      component="main"
      sx={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 2,
        p: 2,
        textAlign: 'center'
      }}
    >
      <Typography variant="h5" component="h1">
        {t('common.pageNotFound')}
      </Typography>
      <Typography color="text.secondary">{t('common.pageNotFoundText')}</Typography>
      {/* A full load, so that nothing of a project that was open stays in memory */}
      <Button variant="contained" component="a" href="/">
        {t('projects.backToHome')}
      </Button>
    </Box>
  );
}
