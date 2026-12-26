'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItem,
  ListItemText,
  TextField,
  Typography
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import FormDialog from '@/components/auth/FormDialog';
import { sendJson } from '@/lib/auth/client';
import { newestOnly } from '@/lib/util/newest-only';

/** Where the owner of a project adds people to it and removes them. Mount it to open it. */
export default function ShareProjectDialog({ project, onClose }) {
  const { t } = useTranslation();
  const [members, setMembers] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [toRemove, setToRemove] = useState(null);
  const nameRef = useRef(null);
  const wasRemoved = useRef(false);
  const url = `/api/projects/${project.id}/members`;

  const loadMembers = useMemo(
    () =>
      newestOnly(
        () => {
          setLoadFailed(false);
          return sendJson('GET', url);
        },
        ({ status, data }) => {
          if (status === 200) setMembers(data);
          else setLoadFailed(true);
        }
      ),
    [url]
  );

  useEffect(() => {
    loadMembers();
  }, [loadMembers]);

  // The button that opened the confirmation is gone with its row, so the focus cannot go back to it
  useEffect(() => {
    if (toRemove || !wasRemoved.current) return;
    wasRemoved.current = false;
    nameRef.current?.focus();
  }, [toRemove]);

  const addMember = async event => {
    event.preventDefault();
    if (adding) return;
    const form = event.currentTarget;
    setError('');
    setAdding(true);
    const { status, data } = await sendJson('POST', url, { username: new FormData(form).get('username') });
    setAdding(false);
    nameRef.current?.focus();
    if (status === 400) return setError(t('sharing.noSuchUser'));
    if (status === 409) return setError(t('sharing.alreadyHasAccess'));
    if (status !== 201) return setError(t('auth.requestFailed'));
    form.reset();
    loadMembers();
    toast.success(t('sharing.added', data), { duration: 4000 });
  };

  const removeMember = async () => {
    const { status } = await sendJson('DELETE', url, { username: toRemove });
    // 404: they left on their own meanwhile
    if (status !== 200 && status !== 404) return t('auth.requestFailed');
    wasRemoved.current = true;
    await loadMembers();
    if (status === 200) toast.success(t('sharing.removed', { username: toRemove }), { duration: 4000 });
  };

  return (
    <>
      <Dialog open onClose={onClose} fullWidth maxWidth="xs" aria-labelledby="share-project-title">
        <DialogTitle id="share-project-title" sx={{ overflowWrap: 'anywhere' }}>
          {t('sharing.title', { name: project.name })}
        </DialogTitle>
        <DialogContent>
          <Typography id="share-project-hint" variant="body2" color="text.secondary">
            {t('sharing.hint')}
          </Typography>
          <Box component="form" onSubmit={addMember} sx={{ display: 'flex', gap: 1, my: 2 }}>
            <TextField
              id="share-username"
              name="username"
              label={t('auth.username')}
              size="small"
              fullWidth
              autoFocus
              autoComplete="off"
              inputRef={nameRef}
              // Not the prop, which adds an asterisk to the label
              inputProps={{
                required: true,
                autoCapitalize: 'none',
                spellCheck: false,
                'aria-describedby': 'share-project-hint'
              }}
            />
            <Button type="submit" variant="contained" disabled={adding} sx={{ flexShrink: 0 }}>
              {t('common.add')}
            </Button>
          </Box>
          {error && <Alert severity="error">{error}</Alert>}

          {loadFailed ? (
            <Alert
              severity="error"
              sx={{ mt: 1 }}
              action={
                <Button color="inherit" size="small" onClick={loadMembers} sx={{ whiteSpace: 'nowrap' }}>
                  {t('common.retry')}
                </Button>
              }
            >
              {t('sharing.loadFailed')}
            </Alert>
          ) : !members ? (
            <Box sx={{ textAlign: 'center', py: 2 }}>
              <CircularProgress size={28} aria-label={t('common.loading')} />
            </Box>
          ) : members.length === 0 ? (
            <Typography color="text.secondary" align="center" sx={{ py: 2 }}>
              {t('sharing.empty')}
            </Typography>
          ) : (
            <List disablePadding>
              {members.map(({ username }) => (
                <ListItem key={username} disableGutters divider sx={{ gap: 1 }}>
                  <ListItemText primary={username} sx={{ overflowWrap: 'anywhere' }} />
                  <Button
                    size="small"
                    color="error"
                    aria-label={`${t('sharing.remove')}: ${username}`}
                    onClick={() => setToRemove(username)}
                    sx={{ flexShrink: 0 }}
                  >
                    {t('sharing.remove')}
                  </Button>
                </ListItem>
              ))}
            </List>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </DialogActions>
      </Dialog>

      {toRemove && (
        <FormDialog
          title={t('sharing.removeTitle', { username: toRemove })}
          description={t('sharing.removeText', { username: toRemove })}
          submitLabel={t('sharing.remove')}
          submitColor="error"
          onSubmit={removeMember}
          onClose={() => setToRemove(null)}
        />
      )}
    </>
  );
}
