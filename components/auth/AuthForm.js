'use client';

import { useState } from 'react';
import { Alert, Box, Button, Paper, TextField, Typography } from '@mui/material';

/**
 * The whole page around a form for people who are not logged in.
 * @param {object} props
 * @param {string} [props.title]
 * @param {string} [props.description]
 * @param {object[]} props.fields TextField props; `name` is the key in the submitted values
 * @param {string} props.submitLabel
 * @param {(values: object) => Promise<string|undefined>} props.onSubmit resolves to an error message, or to
 *   nothing when it has opened another page
 */
export default function AuthForm({ title, description, fields, submitLabel, onSubmit }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setError('');
    setBusy(true);
    const message = await onSubmit(values);
    if (!message) return;
    setError(message);
    setBusy(false);
  };

  return (
    <Box
      component="main"
      sx={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', p: 2 }}
    >
      <Paper elevation={2} sx={{ width: '100%', maxWidth: 400, p: { xs: 3, sm: 4 } }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 1.5, mb: 3 }}>
          <Box component="img" src="/imgs/logo.svg" alt="" sx={{ width: 32, height: 32 }} />
          <Typography variant="h2" component="h1">
            MintSet Studio
          </Typography>
        </Box>
        {title && (
          <Typography variant="h3" component="h2" gutterBottom>
            {title}
          </Typography>
        )}
        {description && (
          <Typography variant="body2" color="text.secondary">
            {description}
          </Typography>
        )}
        <form onSubmit={handleSubmit}>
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
          <Button type="submit" variant="contained" size="large" fullWidth disabled={busy} sx={{ mt: 2 }}>
            {submitLabel}
          </Button>
        </form>
      </Paper>
    </Box>
  );
}
