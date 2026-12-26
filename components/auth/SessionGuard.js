'use client';

import { useEffect } from 'react';
import axios from 'axios';
import { watchSession } from '@/lib/auth/client';
// Also when no other part of the page needs it: loading it removes stored API keys
import '@/lib/store';

/** Must come before everything that sends requests, because effects run in that order. */
export default function SessionGuard() {
  useEffect(() => watchSession(window, axios), []);
  return null;
}
