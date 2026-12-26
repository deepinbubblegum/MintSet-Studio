'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Container,
  List,
  ListItem,
  MenuItem,
  Paper,
  Typography
} from '@mui/material';
import PersonAddAltIcon from '@mui/icons-material/PersonAddAlt';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import FormDialog from '@/components/auth/FormDialog';
import Navbar from '@/components/Navbar/index';
import useCurrentUser from '@/hooks/useCurrentUser';
import { sendJson } from '@/lib/auth/client';
import { isValidPassword, normalizeUsername } from '@/lib/auth/validation';
import { newestOnly } from '@/lib/util/newest-only';

/** For administrators. The middleware answers 404 to everybody else, before any of this is sent. */
export default function UsersPage() {
  const { t } = useTranslation();
  const { user: me, loading } = useCurrentUser();
  const [users, setUsers] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // { action: 'create'|'password'|'disable', user }
  const [dialog, setDialog] = useState(null);
  // The ids of the accounts that are being enabled
  const [enabling, setEnabling] = useState([]);

  const loadUsers = useMemo(
    () =>
      newestOnly(
        () => {
          setLoadFailed(false);
          return sendJson('GET', '/api/users');
        },
        ({ status, data }) => {
          if (status === 200) setUsers(data);
          else setLoadFailed(true);
        }
      ),
    []
  );

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const done = async message => {
    toast.success(message, { duration: 4000 });
    await loadUsers();
  };

  const checkPassword = ({ password, confirmPassword }) => {
    if (!isValidPassword(password)) return t('auth.passwordRule');
    if (password !== confirmPassword) return t('auth.passwordMismatch');
  };

  const createUser = async values => {
    const username = normalizeUsername(values.username);
    if (!username) return t('auth.usernameRule');
    const problem = checkPassword(values);
    if (problem) return problem;
    const { password, role } = values;
    const { status } = await sendJson('POST', '/api/users', { username, password, role });
    if (status === 409) return t('users.nameTaken');
    if (status !== 201) return t('auth.requestFailed');
    await done(t('users.created', { username }));
  };

  const setPassword = async (user, values) => {
    const problem = checkPassword(values);
    if (problem) return problem;
    const { status } = await sendJson('PATCH', `/api/users/${user.id}`, { password: values.password });
    if (status !== 200) return t('auth.requestFailed');
    await done(t('users.passwordSet', user));
  };

  const setDisabled = async (user, disabled) => {
    const { status } = await sendJson('PATCH', `/api/users/${user.id}`, { disabled });
    if (status === 409) return t('users.lastAdmin');
    if (status !== 200) return t('auth.requestFailed');
    // Their own session has ended with it
    if (user.id === me.id) return window.location.replace('/login');
    await done(t(disabled ? 'users.disabledDone' : 'users.enabledDone', user));
  };

  const enable = async user => {
    if (enabling.includes(user.id)) return;
    setEnabling(ids => [...ids, user.id]);
    const problem = await setDisabled(user, false);
    setEnabling(ids => ids.filter(id => id !== user.id));
    if (problem) toast.error(problem, { duration: 4000 });
  };

  const passwordFields = [
    { name: 'password', label: t('auth.password'), helperText: t('auth.passwordRule') },
    { name: 'confirmPassword', label: t('auth.confirmPassword') }
  ].map(field => ({ ...field, type: 'password', autoComplete: 'new-password' }));

  const close = () => setDialog(null);
  const dialogs = {
    create: () => (
      <FormDialog
        title={t('users.create')}
        fields={[
          {
            name: 'username',
            label: t('auth.username'),
            helperText: t('auth.usernameRule'),
            autoComplete: 'off',
            inputProps: { autoCapitalize: 'none', spellCheck: false }
          },
          ...passwordFields,
          {
            name: 'role',
            label: t('users.role'),
            helperText: t('users.roleHelp'),
            select: true,
            defaultValue: 'user',
            children: ['user', 'admin'].map(role => (
              <MenuItem key={role} value={role}>
                {t(role === 'admin' ? 'users.roleAdmin' : 'users.roleUser')}
              </MenuItem>
            ))
          }
        ]}
        submitLabel={t('auth.createAdmin')}
        onSubmit={createUser}
        onClose={close}
      />
    ),
    password: user => (
      <FormDialog
        title={t('users.setPasswordTitle', user)}
        description={t('users.setPasswordText', user)}
        fields={passwordFields}
        submitLabel={t('common.save')}
        onSubmit={values => setPassword(user, values)}
        onClose={close}
      />
    ),
    disable: user => (
      <FormDialog
        title={t('users.disableTitle', user)}
        description={user.id === me.id ? t('users.disableSelfText') : t('users.disableText', user)}
        submitLabel={t('users.disable')}
        submitColor="error"
        onSubmit={() => setDisabled(user, true)}
        onClose={close}
      />
    )
  };

  const isActiveAdmin = user => user.role === 'admin' && !user.disabled;
  const isLastAdmin = user => isActiveAdmin(user) && users.filter(isActiveAdmin).length === 1;

  const renderUser = user => (
    <ListItem key={user.id} divider sx={{ flexWrap: 'wrap', gap: 1, py: 1.5, '&:last-child': { borderBottom: 0 } }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, flex: '1 1 240px', minWidth: 0 }}>
        <Typography
          color={user.disabled ? 'text.secondary' : 'text.primary'}
          sx={{ fontWeight: 500, minWidth: 0, overflowWrap: 'anywhere' }}
        >
          {user.username}
        </Typography>
        {user.id === me.id && <Chip size="small" variant="outlined" label={t('users.you')} />}
        {user.role === 'admin' && <Chip size="small" variant="outlined" color="primary" label={t('users.roleAdmin')} />}
        {user.disabled && <Chip size="small" label={t('users.disabled')} />}
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {user.id !== me.id && (
          <Button
            size="small"
            aria-label={`${t('users.setPassword')}: ${user.username}`}
            onClick={() => setDialog({ action: 'password', user })}
          >
            {t('users.setPassword')}
          </Button>
        )}
        {!isLastAdmin(user) && (
          <Button
            size="small"
            color={user.disabled ? 'primary' : 'error'}
            aria-label={`${t(user.disabled ? 'users.enable' : 'users.disable')}: ${user.username}`}
            aria-disabled={enabling.includes(user.id)}
            onClick={() => (user.disabled ? enable(user) : setDialog({ action: 'disable', user }))}
          >
            {t(user.disabled ? 'users.enable' : 'users.disable')}
          </Button>
        )}
      </Box>
    </ListItem>
  );

  return (
    <>
      <Navbar />
      <Container component="main" maxWidth="md" sx={{ py: 4 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 3 }}>
          <Typography variant="h5" component="h1" sx={{ fontWeight: 600, flexGrow: 1 }}>
            {t('users.title')}
          </Typography>
          <Button variant="contained" startIcon={<PersonAddAltIcon />} onClick={() => setDialog({ action: 'create' })}>
            {t('users.create')}
          </Button>
        </Box>

        {loadFailed || (!loading && !me) ? (
          <Alert
            severity="error"
            action={
              <Button
                color="inherit"
                size="small"
                onClick={() => window.location.reload()}
                sx={{ whiteSpace: 'nowrap' }}
              >
                {t('common.retry')}
              </Button>
            }
          >
            {t('users.loadFailed')}
          </Alert>
        ) : !users || !me ? (
          <Box sx={{ textAlign: 'center', py: 6 }}>
            <CircularProgress aria-label={t('common.loading')} />
          </Box>
        ) : (
          <Paper variant="outlined">
            <List disablePadding>{users.map(renderUser)}</List>
          </Paper>
        )}
      </Container>
      {dialog && dialogs[dialog.action](dialog.user)}
    </>
  );
}
