'use client';

import { useRef, useState } from 'react';
import { AuthError } from './auth-api';

export function useAuthAction() {
  const running = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function run(
    action: () => Promise<void>,
    onError?: (error: unknown) => void,
  ) {
    if (running.current) return;
    running.current = true;
    setPending(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(
        failure instanceof AuthError
          ? failure.message
          : 'Something went wrong. Try again.',
      );
      onError?.(failure);
    } finally {
      running.current = false;
      setPending(false);
    }
  }

  return { pending, error, setError, run };
}
