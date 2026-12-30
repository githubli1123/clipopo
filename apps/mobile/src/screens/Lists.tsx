import {
  recycleBinExpiresAt,
  type CloudDocument,
  type ListClipJobsResponse,
  type ClipJobStatus,
} from '@clipopo/shared';
import { AppState, FlatList, Pressable, Text, TextInput, View } from 'react-native';
import { MagnifyingGlassIcon, ArrowSquareOutIcon } from 'phosphor-react-native';
import { useEffect, useMemo, useState } from 'react';
import type { MobileClient, Session } from '../api';
import { PendingShares } from './PendingShares';
import { libraryRows } from '../library';
import { Button, s, usePalette } from '../ui';

type Common = { refreshing: boolean; refresh: () => void; open: (id: string) => void };
const labels: Record<ClipJobStatus, string> = {
  queued: '排队中',
  leased: '已接单',
  capturing: '正在采集',
  processing_ai: '正在处理',
  waiting_human: '待人工验证，请在电脑上处理',
  completed: '已完成',
  failed: '失败',
  canceled: '已取消',
};

export function Tasks({
  notified,
  session,
  client,
  open,
  report,
}: {
  notified?: string;
  session: Session;
  client: MobileClient;
  open: Common['open'];
  report: (e: unknown) => void;
}) {
  const c = usePalette();
  const [cursor, setCursor] = useState<string>();
  const [page, setPage] = useState<ListClipJobsResponse>();
  const [revision, setRevision] = useState(0);
  const [refreshing, setRefreshing] = useState(true);
  useEffect(() => {
    let active = true;
    let running = false;
    const update = () => {
      if (running || AppState.currentState === 'background') return;
      running = true;
      void client
        .jobs(cursor)
        .then(async (value) => {
          if (!active) return;
          if (!cursor && notified) {
            try {
              const job =
                value.jobs.find((item) => item.id === notified) ?? (await client.job(notified));
              if (active)
                setPage({
                  ...value,
                  jobs: [job, ...value.jobs.filter((item) => item.id !== notified)],
                });
              return;
            } catch (error) {
              if (active) report(error);
            }
          }
          if (active) setPage(value);
        })
        .catch((e: unknown) => {
          if (active) report(e);
        })
        .finally(() => {
          running = false;
          if (active) setRefreshing(false);
        });
    };
    update();
    const event = AppState.addEventListener('change', (state) => {
      if (state === 'active') update();
    });
    const timer = setInterval(update, 4000);
    return () => {
      active = false;
      event.remove();
      clearInterval(timer);
    };
  }, [client, cursor, revision, report, notified]);
  function refresh() {
    setRefreshing(true);
    setRevision((n) => n + 1);
  }
  function jump(next?: string) {
    setRefreshing(true);
    setPage(undefined);
    setCursor(next);
  }
  return (
    <FlatList
      key={cursor ?? ''}
      ListHeaderComponent={
        cursor ? (
          <Button title="回到最新任务" onPress={() => jump()} />
        ) : (
          <PendingShares
            session={session}
            client={client}
            open={open}
            refresh={refresh}
            report={report}
          />
        )
      }
      ListFooterComponent={
        page?.nextCursor ? (
          <Button title="更早的任务" onPress={() => jump(page.nextCursor ?? undefined)} />
        ) : undefined
      }
      data={page?.jobs ?? []}
      keyExtractor={(job) => job.id}
      refreshing={refreshing}
      onRefresh={refresh}
      ListEmptyComponent={
        <Text style={[s.notice, { color: c.muted }]}>
          {refreshing ? '正在加载…' : '还没有云端剪藏任务'}
        </Text>
      }
      renderItem={({ item }) => {
        const failed = item.status === 'failed';
        const completed = item.status === 'completed';
        const warning = failed || item.status === 'waiting_human';
        return (
          <Pressable
            style={[s.cell, { borderColor: c.line }]}
            disabled={!completed}
            accessibilityRole={completed ? 'button' : 'text'}
            onPress={() => {
              if (completed) open(item.docId);
            }}
          >
            <View style={s.row}>
              <Text style={[s.item, s.flex, { color: warning ? c.danger : c.accent }]}>
                {item.id === notified ? '通知 · ' : ''}
                {labels[item.status]}
              </Text>
              {completed ? <ArrowSquareOutIcon color={c.muted} size={20} /> : null}
            </View>
            <Text numberOfLines={2} style={[s.meta, { color: c.text }]}>
              {item.url}
            </Text>
            {failed ? (
              <Text style={{ color: c.danger }}>
                {[item.failedStage, item.errorMessage || item.errorCode]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            ) : null}
            {item.degradedReasons?.length ? (
              <Text style={{ color: c.danger }}>
                部分媒体缺失 · {item.degradedReasons.join('、')}
              </Text>
            ) : null}
            <Text style={[s.meta, { color: c.muted }]}>
              {new Date(item.createdAt).toLocaleString()}
            </Text>
          </Pressable>
        );
      }}
    />
  );
}

export function Documents({
  docs,
  query,
  onQuery,
  trash,
  refreshing,
  refresh,
  open,
}: Common & {
  docs: Map<string, CloudDocument>;
  trash: boolean;
  query: string;
  onQuery: (text: string) => void;
}) {
  const c = usePalette();
  const rows = useMemo(() => libraryRows(docs.values(), trash, query), [docs, trash, query]);
  return (
    <>
      <View style={[s.row, s.field, { marginHorizontal: 18, backgroundColor: c.surface }]}>
        <MagnifyingGlassIcon size={20} color={c.muted} />
        <TextInput
          placeholder="搜索标题、正文、目录和标签"
          accessibilityLabel="搜索资料库"
          placeholderTextColor={c.muted}
          value={query}
          onChangeText={onQuery}
          clearButtonMode="always"
          style={[s.flex, { color: c.text, fontSize: 16, padding: 0 }]}
        />
      </View>
      <FlatList
        data={rows}
        keyExtractor={(doc) => doc.id}
        refreshing={refreshing}
        onRefresh={refresh}
        ListEmptyComponent={
          <Text style={[s.notice, { color: c.muted }]}>
            {refreshing
              ? '正在加载…'
              : query
                ? '没有匹配的文档'
                : trash
                  ? '回收站为空'
                  : '还没有文档，点右上角的加号剪藏链接。'}
          </Text>
        }
        renderItem={({ item }) => {
          const expires = recycleBinExpiresAt(item.deletedAt);
          return (
            <Pressable
              accessibilityRole="button"
              style={({ pressed }) => [
                s.cell,
                { borderColor: c.line, opacity: pressed ? 0.65 : 1 },
              ]}
              onPress={() => open(item.id)}
            >
              <Text numberOfLines={1} style={[s.meta, { color: c.muted }]}>
                {item.folderPath || '根目录'} · {new Date(item.updatedAt).toLocaleDateString()}
              </Text>
              <Text numberOfLines={2} style={[s.item, { color: c.text }]}>
                {item.title}
              </Text>
              {item.tags.length > 0 || expires ? (
                <Text numberOfLines={1} style={[s.meta, { color: expires ? c.danger : c.accent }]}>
                  {expires
                    ? '保留至 ' + new Date(expires).toLocaleDateString()
                    : item.tags.map((tag) => '#' + tag).join('   ')}
                </Text>
              ) : null}
            </Pressable>
          );
        }}
      />
    </>
  );
}
