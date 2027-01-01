import { videoNoteMaterials, type CloudDocument } from '@clipopo/shared';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import type { MobileClient } from '../api';
import { summarizeNote, type SummaryResult } from '../reader/video-summary';
import { Button, s } from '../ui';

export function VideoSummary({
  doc,
  client,
  onError,
  onReady,
}: {
  doc: CloudDocument;
  client: MobileClient;
  onError: (e: unknown) => void;
  onReady: (result: SummaryResult) => void;
}) {
  const [busy, setBusy] = useState(false);
  const source = useMemo(() => videoNoteMaterials(doc), [doc]);
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    setBusy(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [doc.id, doc.version, doc.deletedAt, client]);
  if (
    doc.deletedAt ||
    !source ||
    !source.media.durationSec ||
    (!source.frames.length && !source.text)
  )
    return null;
  const run = async (mode: 'flash' | 'pro') => {
    if (pending.current) return;
    const lifetime = new AbortController();
    pending.current = lifetime;
    setBusy(true);
    const confirm = (message: string, action: string) =>
      new Promise<boolean>((resolve) => {
        Alert.alert(
          (mode === 'flash' ? 'Flash' : 'Pro') + ' 总结 · ' + doc.title,
          message,
          [
            { text: '取消', style: 'cancel', onPress: () => resolve(false) },
            { text: action, onPress: () => resolve(true) },
          ],
          { cancelable: true, onDismiss: () => resolve(false) },
        );
      });
    try {
      const result = await summarizeNote(doc, client, mode, confirm, lifetime.signal);
      if (result && !lifetime.signal.aborted) onReady(result);
    } catch (error) {
      if (!lifetime.signal.aborted) onError(error);
    } finally {
      if (pending.current === lifetime) {
        pending.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <View style={s.head}>
      <Button title="Flash 总结" tone="subtle" disabled={busy} onPress={() => void run('flash')} />
      <Button title="Pro 总结" tone="subtle" disabled={busy} onPress={() => void run('pro')} />
    </View>
  );
}
