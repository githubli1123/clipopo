import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Text, View } from 'react-native';
import type { MobileClient, Session } from '../api';
import { shares } from '../session';
import { pendingShares, submitShare, type Share } from '../shares';
import { Button, s, usePalette } from '../ui';

interface Props {
  session: Session;
  client: MobileClient;
  open: (id: string) => void;
  refresh: () => void;
  report: (error: unknown) => void;
}

export function PendingShares({ session, client, open, refresh, report }: Props) {
  const c = usePalette();
  const [items, setItems] = useState<Share[]>([]);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const update = useCallback(async () => {
    const current = ++generation.current;
    const next = pendingShares(await shares.list(), session);
    if (current === generation.current) setItems(next);
  }, [session]);
  useEffect(() => {
    if (busy) return;
    const load = () => {
      if (AppState.currentState === 'active') void update().catch(report);
    };
    load();
    const event = AppState.addEventListener('change', (state) => {
      if (state === 'active') load();
    });
    const timer = setInterval(load, 4000);
    return () => {
      generation.current++;
      clearInterval(timer);
      event.remove();
    };
  }, [update, report, busy]);

  function run(item: Share, discard = false) {
    if (busy) return;
    setBusy(true);
    const resolve = (id: string, docId: string | null) => shares.resolve(id, docId);
    const action = discard ? resolve(item.id, null) : submitShare(item, client, resolve);
    void action
      .then(refresh)
      .catch(report)
      .finally(() => setBusy(false));
  }
  return (
    <>
      {items.map((item) => (
        <View key={item.id} style={[s.cell, { borderColor: c.line }]}>
          <Text style={[s.item, { color: item.state === 'failed' ? c.danger : c.text }]}>
            {item.state === 'duplicate'
              ? '分享的链接已收藏'
              : item.state === 'failed'
                ? '分享未确认 · ' + item.detail
                : '分享已保存在本机，等待系统提交'}
          </Text>
          <Text numberOfLines={3} style={[s.meta, { color: c.muted }]}>
            {item.url}
          </Text>
          {item.state !== 'queued' ? (
            <View style={s.wrap}>
              {item.state === 'duplicate' ? (
                <>
                  <Button
                    title="查看原文档"
                    disabled={busy}
                    tone="primary"
                    onPress={() => open(item.docId)}
                  />
                  <Button
                    title="重新抓取"
                    disabled={busy}
                    tone="subtle"
                    onPress={() =>
                      Alert.alert('重新抓取并覆盖？', '保留原目录、标签和上一版正文。', [
                        { text: '取消', style: 'cancel' },
                        { text: '确认覆盖', style: 'destructive', onPress: () => run(item) },
                      ])
                    }
                  />
                </>
              ) : (
                <Button title="重试提交" disabled={busy} tone="primary" onPress={() => run(item)} />
              )}
              <Button
                title="移除分享记录"
                disabled={busy}
                onPress={() =>
                  Alert.alert('移除本机分享记录？', '云端的文档和任务会保留。', [
                    { text: '取消', style: 'cancel' },
                    { text: '移除', style: 'destructive', onPress: () => run(item, true) },
                  ])
                }
              />
            </View>
          ) : null}
        </View>
      ))}
    </>
  );
}
