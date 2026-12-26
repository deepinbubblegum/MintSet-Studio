'use client';

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import AuthForm from '@/components/auth/AuthForm';
import { postAuth } from '@/lib/auth/client';
import { isValidPassword, normalizeUsername } from '@/lib/auth/validation';

export default function SetupPage() {
  const { t } = useTranslation();
  // The desktop app opens /setup#token=...
  const [givenToken] = useState(() =>
    typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '')
  );

  useEffect(() => {
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  const setUp = async ({ token, username, password, confirmPassword }) => {
    if (!normalizeUsername(username)) return t('auth.usernameRule');
    if (!isValidPassword(password)) return t('auth.passwordRule');
    if (password !== confirmPassword) return t('auth.passwordMismatch');

    const status = await postAuth('setup', { token: token.trim(), username, password });
    if (status === 403) return t('auth.wrongSetupToken');
    if (status === 409) return t('auth.alreadySetUp');
    if (status === 429) return t('auth.tooManyAttempts');
    if (status !== 201) return t('auth.requestFailed');
    window.location.replace('/login');
  };

  return (
    <AuthForm
      title={t('auth.setupTitle')}
      description={t('auth.setupDescription')}
      fields={[
        {
          name: 'token',
          label: t('auth.setupToken'),
          helperText: t('auth.setupTokenHelp'),
          defaultValue: givenToken,
          autoFocus: !givenToken,
          autoComplete: 'off',
          inputProps: { autoCapitalize: 'none', spellCheck: false }
        },
        {
          name: 'username',
          label: t('auth.username'),
          helperText: t('auth.usernameRule'),
          autoFocus: Boolean(givenToken),
          autoComplete: 'username',
          inputProps: { autoCapitalize: 'none', spellCheck: false }
        },
        {
          name: 'password',
          label: t('auth.password'),
          helperText: t('auth.passwordRule'),
          type: 'password',
          autoComplete: 'new-password'
        },
        { name: 'confirmPassword', label: t('auth.confirmPassword'), type: 'password', autoComplete: 'new-password' }
      ]}
      submitLabel={t('auth.createAdmin')}
      onSubmit={setUp}
    />
  );
}
