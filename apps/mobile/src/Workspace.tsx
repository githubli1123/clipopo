import type { CloudDocument } from '@clipopo/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, BackHandler, Text, View } from 'react-native';
import {
  BellIcon,
  BellSlashIcon,
  BooksIcon,
  ListChecksIcon,
  PlusIcon,
  SignOutIcon,
  TrashIcon,
} from 'phosphor-react-native';
import { emptyLibrary, mobileClient, SessionExpired, type Session } from './api';
import { useTaskNotifications } from './notifications';
import { Capture } from './screens/Capture';
import { Documents, Tasks } from './screens/Lists';
import { Organize } from './screens/Organize';
import { Reader } from './screens/Reader';
import { Button, message, s, usePalette } from './ui';

const tabs = [
  { name: '资料库', icon: BooksIcon },
  { name: '任务', icon: ListChecksIcon },
  { name: '回收站', icon: TrashIcon },
] as const;
type Tab = (typeof tabs)[number]['name'];

export function Workspace({
  session,
  onLogout,
}: {
  session: Session;
  onLogout: (reason?: string) => void;
}) {
  const c = usePalette();
  const client = useMemo(() => mobileClient(session), [session]);
  const [tab, setTab] = useState<Tab>('资料库');
  const [query, setQuery] = useState('');
  const [library, setLibrary] = useState(emptyLibrary);
  const latest = useRef(library);
  const [reading, setReading] = useState<string>();
  const [editing, setEditing] = useState<CloudDocument>();
  const [notified, setNotified] = useState<string>();
  const [capture, setCapture] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const loading = useRef<Promise<void> | null>(null);
  const doc = reading ? library.docs.get(reading) : undefined;

  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const report = useCallback(
    (e: unknown) => {
      if (!active.current) return;
      if (e instanceof SessionExpired) {
        active.current = false;
        onLogout(e.message);
      } else setError(message(e));
    },
    [onLogout],
  );

  const showTask = useCallback(
    (id: string) => {
      setTab('任务');
      setNotified(id);
      if (!editing) setReading(undefined);
    },
    [editing],
  );
  const push = useTaskNotifications(client, showTask, report);

  const refresh = useCallback(
    (silent = false) => {
      if (loading.current) return loading.current;
      if (!silent) setRefreshing(true);
      async function load() {
        const next = await client.pull(latest.current);
        latest.current = next;
        setLibrary(next);
      }
      loading.current = load().finally(() => {
        setRefreshing(false);
        loading.current = null;
      });
      return loading.current;
    },
    [client],
  );

  useEffect(() => {
    const update = () => void refresh(true).catch(report);
    update();
    const event = AppState.addEventListener('change', (state) => {
      if (state === 'active') update();
    });
    const interval = setInterval(() => {
      if (AppState.currentState === 'active') update();
    }, 30000);
    return () => {
      event.remove();
      clearInterval(interval);
    };
  }, [refresh, report]);

  const back = useCallback(() => {
    if (busy) return true;
    if (editing) setEditing(undefined);
    else if (reading) setReading(undefined);
    else if (capture) setCapture(false);
    else return false;
    setError('');
    return true;
  }, [editing, reading, capture, busy]);

  useEffect(() => {
    const event = BackHandler.addEventListener('hardwareBackPress', back);
    return () => event.remove();
  }, [back]);

  function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    void action()
      .catch(report)
      .finally(() => setBusy(false));
  }

  async function afterWrite() {
    if (loading.current) await loading.current;
    await refresh();
  }

  function openLatest(id: string, reused = false) {
    run(async () => {
      await afterWrite();
      if (!latest.current.docs.has(id)) throw new Error('未找到该文档，可能已超过回收站保留期');
      setReading(id);
      if (reused) Alert.alert('已打开已有总结', '相同素材已完成分析，本次没有重复扣分。');
    });
  }

  function open(id: string) {
    if (latest.current.docs.has(id)) setReading(id);
    else openLatest(id);
  }

  function show() {
    if (capture)
      return (
        <Capture
          busy={busy}
          onCancel={back}
          submit={(url, id) => client.submit(url, id)}
          run={run}
          onShow={(id) => {
            setCapture(false);
            if (id) open(id);
            else {
              setTab('任务');
              void afterWrite().catch(report);
            }
          }}
        />
      );
    if (editing) {
      const folders = new Set<string>();
      for (const item of library.docs.values()) {
        if (item.folderPath && !item.deletedAt) folders.add(item.folderPath);
      }
      return (
        <Organize
          doc={editing}
          folders={[...folders].sort()}
          busy={busy}
          onBack={back}
          onSave={(patch) =>
            run(async () => {
              if (Object.keys(patch).length) await client.change(editing.id, patch);
              setEditing(undefined);
              await afterWrite();
            })
          }
          onRemove={() =>
            run(async () => {
              await client.remove(editing);
              setEditing(undefined);
              setReading(undefined);
              await afterWrite();
            })
          }
        />
      );
    }
    if (doc)
      return (
        <Reader
          doc={doc}
          client={client}
          onClose={back}
          onAnalysis={(result) => {
            if ('docId' in result) openLatest(result.docId, result.reused);
            else showTask(result.jobId);
          }}
          onError={report}
          onEdit={() => {
            if (!doc.deletedAt) {
              setEditing(doc);
              return;
            }
            run(async () => {
              await client.restore(doc.id);
              setReading(undefined);
              setTab('资料库');
              await afterWrite();
            });
          }}
        />
      );
    const actions = {
      open,
      refreshing,
      refresh: () => {
        setError('');
        void refresh().catch(report);
      },
    };
    return (
      <>
        <View style={s.head}>
          <View style={s.flex}>
            <Text style={[s.title, { color: c.text }]}>{tab}</Text>
            <Text style={[s.meta, { color: c.muted }]} numberOfLines={1}>
              {session.user.email}
            </Text>
          </View>
          {tab === '任务' ? (
            <Button
              title={
                push.enabled === undefined ? '刷新通知设置' : push.enabled ? '关闭通知' : '开启通知'
              }
              icon={push.enabled ? BellIcon : BellSlashIcon}
              iconOnly
              selected={push.enabled}
              disabled={push.saving || busy}
              onPress={() => {
                if (push.enabled !== false) return run(push.toggle);
                Alert.alert(
                  '开启任务通知？',
                  '剪藏完成、失败或需要电脑验证时提醒你。通过 Expo 发送任务编号和状态，不发送原文和网址。',
                  [
                    { text: '取消', style: 'cancel' },
                    { text: '开启通知', onPress: () => run(push.toggle) },
                  ],
                );
              }}
            />
          ) : null}
          <Button
            disabled={push.saving || busy}
            title="退出登录"
            icon={SignOutIcon}
            iconOnly
            onPress={() =>
              Alert.alert('退出登录？', session.origin, [
                { text: '取消', style: 'cancel' },
                {
                  text: '退出登录',
                  style: 'destructive',
                  onPress: () =>
                    run(async () => {
                      await push.disconnect();
                      active.current = false;
                      onLogout();
                    }),
                },
              ])
            }
          />
          <Button
            title="剪藏链接"
            icon={PlusIcon}
            iconOnly
            tone="primary"
            onPress={() => setCapture(true)}
          />
        </View>
        {tab === '任务' ? (
          <Tasks
            key={notified}
            notified={notified}
            docs={library.docs}
            session={session}
            client={client}
            open={openLatest}
            report={report}
          />
        ) : (
          <Documents
            docs={library.docs}
            query={query}
            onQuery={setQuery}
            trash={tab === '回收站'}
            {...actions}
          />
        )}
        <View
          style={[
            s.head,
            {
              borderTopColor: c.line,
              borderTopWidth: 1,
              justifyContent: 'space-around',
              flexWrap: 'wrap',
            },
          ]}
        >
          {tabs.map((item) => (
            <Button
              key={item.name}
              title={item.name}
              icon={item.icon}
              selected={tab === item.name}
              onPress={() => {
                setNotified(undefined);
                if (item.name !== '任务') void refresh().catch(report);
                setQuery('');
                setTab(item.name);
              }}
            />
          ))}
        </View>
      </>
    );
  }

  return (
    <View style={s.fill}>
      {error ? (
        <View style={[s.head, { backgroundColor: c.surface }]}>
          <Text accessibilityRole="alert" style={[s.flex, s.meta, { color: c.danger }]}>
            {error}
          </Text>
          <Button title="关闭" onPress={() => setError('')} />
        </View>
      ) : null}
      {busy ? <ActivityIndicator color={c.accent} /> : null}
      {show()}
    </View>
  );
}
