'use client';

import { useEffect } from 'react';
import axios from 'axios';
import { watchSession } from '@/lib/auth/client';
import { toast } from 'sonner';
import { MODEL_NOT_READY } from '@/constant/model';
import i18n from '@/lib/i18n';
// Also when no other part of the page needs it: loading it removes stored API keys
import '@/lib/store';

/** Tells what to do, because some screens only say that something failed */
function explain(error) {
  if (error !== MODEL_NOT_READY) return undefined;
  const text = i18n.t('models.notReady');
  // The id leaves one message when a hundred requests are refused
  toast.error(text, { id: 'model-not-ready', duration: 6000 });
  return text;
}

/** Must come before everything that sends requests, because effects run in that order. */
export default function SessionGuard() {
  useEffect(() => watchSession(window, axios, explain), []);
  return null;
}
