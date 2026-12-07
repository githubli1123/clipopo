import type { SystemHealth } from '@clipopo/shared';
import { useState, type JSX } from 'react';

export function App(): JSX.Element {
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleCheckHealth(): Promise<void> {
    setErrorMessage(null);
    if (!window.clipopoBridge) {
      setErrorMessage('Preload bridge unavailable');
      return;
    }

    try {
      const result = await window.clipopoBridge.getHealth();
      setHealth(result);
    } catch (error: unknown) {
      setErrorMessage(error instanceof Error ? error.message : 'Unknown IPC error');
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
      {health && <pre>{JSON.stringify(health, null, 2)}</pre>}
      {errorMessage && <p role="alert">{errorMessage}</p>}
    </main>
  );
}
