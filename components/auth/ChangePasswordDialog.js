'use client';

import { useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { postAuth } from '@/lib/auth/client';
import { isValidPassword } from '@/lib/auth/validation';

export default function ChangePasswordDialog({ username, onClose }) {
  const { t } = useTranslation();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const change = async ({ currentPassword, newPassword, confirmPassword }) => {
    if (!isValidPassword(newPassword)) return t('auth.passwordRule');
    if (newPassword !== confirmPassword) return t('auth.passwordMismatch');
    const status = await postAuth('password', { currentPassword, newPassword });
    if (status === 403) return t('auth.wrongCurrentPassword');
    if (status === 429) return t('auth.tooManyAttempts');
    if (status !== 200) return t('auth.requestFailed');
  };

  const handleSubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setError('');
    setBusy(true);
    const message = await change(values);
    setBusy(false);
    if (message) return setError(message);
    toast.success(t('auth.passwordChanged'), { duration: 4000 });
    onClose();
  };

  const fields = [
    { name: 'currentPassword', label: t('auth.currentPassword'), autoComplete: 'current-password', autoFocus: true },
    {
      name: 'newPassword',
      label: t('auth.newPassword'),
      autoComplete: 'new-password',
      helperText: t('auth.passwordRule')
    },
    { name: 'confirmPassword', label: t('auth.confirmPassword'), autoComplete: 'new-password' }
  ];

  return (
    <Dialog
      open
      onClose={() => !busy && onClose()}
      fullWidth
      maxWidth="xs"
      aria-labelledby="change-password-title"
      PaperProps={{ component: 'form', onSubmit: handleSubmit }}
    >
      <DialogTitle id="change-password-title">{t('auth.changePassword')}</DialogTitle>
      <DialogContent>
        {/* Tells password managers whose password this is */}
        <input type="text" autoComplete="username" value={username} readOnly hidden />
        {fields.map(field => (
          <TextField
            key={field.name}
            id={field.name}
            type="password"
            fullWidth
            margin="normal"
            {...field}
            // Not the prop, which adds an asterisk to every label
            inputProps={{ required: true, ...field.inputProps }}
          />
        ))}
        {error && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="contained" disabled={busy}>
          {t('common.save')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
