import type { ResultEnvelope, SystemHealth } from '@clipopo/shared';
import { useState, type JSX } from 'react';
import { useGlobalErrorReporter } from './hooks/useGlobalErrorReporter.js';

export function App(): JSX.Element {
  useGlobalErrorReporter();

  const [healthResult, setHealthResult] = useState<ResultEnvelope<SystemHealth> | null>(null);
  const [bridgeError, setBridgeError] = useState<string | null>(null);

  async function handleCheckHealth(): Promise<void> {
    setBridgeError(null);
    if (!window.clipopoBridge) {
      setBridgeError('Preload bridge unavailable');
      return;
    }

    try {
      const result = await window.clipopoBridge.getHealth();
      setHealthResult(result);
    } catch (error: unknown) {
      setBridgeError(error instanceof Error ? error.message : 'Unknown IPC error');
    }
  }

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: '2rem', lineHeight: 1.6 }}>
      <h1>clipopo Day 0 Shell</h1>
      <p>Electron + React + TypeScript strict boundary scaffold is active.</p>
      <button
        type="button"
        onClick={() => {
          void handleCheckHealth();
        }}
      >
        Ping Core via Typed IPC
      </button>
      {healthResult && <pre>{JSON.stringify(healthResult, null, 2)}</pre>}
      {bridgeError && <p role="alert">{bridgeError}</p>}
    </main>
  );
}
