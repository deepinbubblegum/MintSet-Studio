'use client';

import { useId, useState } from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  TextField
} from '@mui/material';
import { useTranslation } from 'react-i18next';

/**
 * A dialog with a few fields, or with none to ask for a confirmation. Mount it to open it.
 * @param {object} props
 * @param {string} props.title
 * @param {string} [props.description]
 * @param {object[]} [props.fields] TextField props; `name` is the key in the submitted values
 * @param {string} props.submitLabel
 * @param {string} [props.submitColor]
 * @param {(values: object) => Promise<string|undefined>} props.onSubmit resolves to an error message, or to
 *   nothing when it is done and the dialog can close
 * @param {() => void} props.onClose
 */
export default function FormDialog({
  title,
  description,
  fields = [],
  submitLabel,
  submitColor = 'primary',
  onSubmit,
  onClose,
  children
}) {
  const { t } = useTranslation();
  const id = useId();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setError('');
    setBusy(true);
    const message = await onSubmit(values);
    setBusy(false);
    if (message) return setError(message);
    onClose();
  };

  return (
    <Dialog
      open
      onClose={() => !busy && onClose()}
      fullWidth
      maxWidth="xs"
      aria-labelledby={`${id}-title`}
      aria-describedby={description && `${id}-description`}
      PaperProps={{ component: 'form', onSubmit: handleSubmit }}
    >
      <DialogTitle id={`${id}-title`} sx={{ overflowWrap: 'anywhere' }}>
        {title}
      </DialogTitle>
      <DialogContent>
        {children}
        {description && (
          <DialogContentText id={`${id}-description`} sx={{ overflowWrap: 'anywhere' }}>
            {description}
          </DialogContentText>
        )}
        {fields.map((field, index) => (
          <TextField
            key={field.name}
            id={field.name}
            fullWidth
            margin="normal"
            autoFocus={index === 0}
            {...field}
            // Not the prop, which adds an asterisk to every label
            inputProps={{ required: true, ...field.inputProps }}
          />
        ))}
        {error && (
          <Alert severity="error" sx={{ mt: 1 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy} autoFocus={fields.length === 0}>
          {t('common.cancel')}
        </Button>
        {/* Not disabled, which would take the focus away from people who use the keyboard */}
        <Button type="submit" variant="contained" color={submitColor} aria-disabled={busy}>
          {submitLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
