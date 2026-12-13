'use client';

import { useSyncExternalStore } from 'react';

const flowKey = 'chatly:auth-flow';
export const otpResendDelay = 60_000;
const changeEvent = 'chatly:auth-flow-updated';
let inMemory: string | null = null;

export type AuthFlow =
  | { type: 'verify'; email: string; registrationId: string; resendAt: number }
  | { type: 'reset'; email: string }
  | { type: 'notice'; reason: 'verified' | 'reset' };

function subscribe(listener: () => void) {
  window.addEventListener(changeEvent, listener);
  return () => window.removeEventListener(changeEvent, listener);
}

function readFlow() {
  try {
    return sessionStorage.getItem(flowKey);
  } catch {
    return inMemory;
  }
}

export function useAuthFlow(): AuthFlow | null {
  const snapshot = useSyncExternalStore(subscribe, readFlow, () => null);
  if (!snapshot) return null;
  try {
    return JSON.parse(snapshot) as AuthFlow;
  } catch {
    return null;
  }
}

export function saveAuthFlow(flow: AuthFlow | null) {
  inMemory = flow ? JSON.stringify(flow) : null;
  try {
    if (inMemory) sessionStorage.setItem(flowKey, inMemory);
    else sessionStorage.removeItem(flowKey);
  } catch {
    // In-memory fallback still supports navigation when tab storage is unavailable.
  }
  window.dispatchEvent(new Event(changeEvent));
}
