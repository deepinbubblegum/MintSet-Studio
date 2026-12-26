'use client';

import { useTranslation } from 'react-i18next';
import AuthForm from '@/components/auth/AuthForm';
import { postAuth } from '@/lib/auth/client';
import { safeRedirect } from '@/lib/auth/validation';

export default function LoginPage() {
  const { t } = useTranslation();

  const logIn = async values => {
    const status = await postAuth('login', values);
    if (status === 401) return t('auth.wrongLogin');
    if (status === 429) return t('auth.tooManyAttempts');
    if (status !== 200) return t('auth.requestFailed');
    // A full load, so that nothing of whoever used this browser before stays in memory
    window.location.replace(safeRedirect(new URLSearchParams(window.location.search).get('redirect')));
  };

  return (
    <AuthForm
      fields={[
        {
          name: 'username',
          label: t('auth.username'),
          autoComplete: 'username',
          inputProps: { autoCapitalize: 'none', spellCheck: false }
        },
        { name: 'password', label: t('auth.password'), type: 'password', autoComplete: 'current-password' }
      ]}
      submitLabel={t('auth.logIn')}
      onSubmit={logIn}
    />
  );
}
