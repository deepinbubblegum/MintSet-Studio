'use client';

import { Box, Button, TextField } from '@mui/material';
import { useTranslation } from 'react-i18next';

/**
 * A key or token, which the server never sends back: always empty at first, also when one is saved.
 * @param {{ label: string, isSet: boolean, onRemove: () => void }} props onRemove runs after the person confirmed.
 *   Everything else goes to the text field
 */
export default function SecretField({ label, isSet, onRemove, ...props }) {
  const { t } = useTranslation();
  return (
    <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
      <TextField
        fullWidth
        type="password"
        autoComplete="new-password"
        label={label}
        {...props}
        {...(isSet && { placeholder: t('settings.secretKeep'), InputLabelProps: { shrink: true } })}
      />
      {isSet && (
        <Button
          color="error"
          onClick={() => window.confirm(t('settings.secretRemoveConfirm', { name: label })) && onRemove()}
          aria-label={`${t('settings.secretRemove')}: ${label}`}
          sx={{ mt: 1, flexShrink: 0 }}
        >
          {t('settings.secretRemove')}
        </Button>
      )}
    </Box>
  );
}
