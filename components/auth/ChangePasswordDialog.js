'use client';

import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { postAuth } from '@/lib/auth/client';
import { isValidPassword } from '@/lib/auth/validation';
import FormDialog from './FormDialog';

export default function ChangePasswordDialog({ username, onClose }) {
  const { t } = useTranslation();

  const change = async ({ currentPassword, newPassword, confirmPassword }) => {
    if (!isValidPassword(newPassword)) return t('auth.passwordRule');
    if (newPassword !== confirmPassword) return t('auth.passwordMismatch');
    const status = await postAuth('password', { currentPassword, newPassword });
    if (status === 403) return t('auth.wrongCurrentPassword');
    if (status === 429) return t('auth.tooManyAttempts');
    if (status !== 200) return t('auth.requestFailed');
    toast.success(t('auth.passwordChanged'), { duration: 4000 });
  };

  const fields = [
    { name: 'currentPassword', label: t('auth.currentPassword'), autoComplete: 'current-password' },
    {
      name: 'newPassword',
      label: t('auth.newPassword'),
      autoComplete: 'new-password',
      helperText: t('auth.passwordRule')
    },
    { name: 'confirmPassword', label: t('auth.confirmPassword'), autoComplete: 'new-password' }
  ];

  return (
    <FormDialog
      title={t('auth.changePassword')}
      fields={fields.map(field => ({ ...field, type: 'password' }))}
      submitLabel={t('common.save')}
      onSubmit={change}
      onClose={onClose}
    >
      {/* Tells password managers whose password this is */}
      <input type="text" autoComplete="username" value={username} readOnly hidden />
    </FormDialog>
  );
}
