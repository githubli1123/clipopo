import { useEffect, useState } from 'react';

// A disconnected client may still have the last task snapshot at the deadline.
export function useVerificationExpired(deadline?: string) {
  const [expired, setExpired] = useState<string>();
  useEffect(() => {
    if (!deadline) return;
    const timer = window.setTimeout(() => setExpired(deadline), Date.parse(deadline) - Date.now());
    return () => window.clearTimeout(timer);
  }, [deadline]);
  return !!deadline && expired === deadline;
}
