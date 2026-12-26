'use client';

import { useEffect, useState } from 'react';

// One request per page load is enough: logging in and out both load the page again
let request;

async function loadUser() {
  try {
    const response = await fetch('/api/auth/me');
    if (response.ok) return await response.json();
  } catch (error) {
    console.error('Failed to load the account:', error);
  }
  request = undefined;
  return null;
}

/**
 * @returns {{ user: { id: string, username: string, role: 'admin'|'user' }|null, loading: boolean }}
 */
export default function useCurrentUser() {
  const [state, setState] = useState({ user: null, loading: true });

  useEffect(() => {
    let mounted = true;
    request ??= loadUser();
    request.then(user => mounted && setState({ user, loading: false }));
    return () => {
      mounted = false;
    };
  }, []);

  return state;
}
