import {
  recycleBinExpiresAt,
  type CloudDocument,
  type ListClipJobsResponse,
  type ClipJobStatus,
  type ClipJobDto,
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
  processing_ai: '云端分析中',
  waiting_human: '待人工验证，请在电脑上处理',
  completed: '已完成',
  failed: '失败',
  canceled: '已取消',
};

function failureLabel(stage?: string) {
  if (stage === 'transcript') return '语音转写';
  if (stage === 'ai_summary') return '图文总结';
  return stage;
}

function CreditDetails({
  job,
  client,
  report,
  refresh,
}: {
  job: ClipJobDto;
  client: MobileClient;
  report: (e: unknown) => void;
  refresh: () => void;
}) {
  const c = usePalette();
  const [busy, setBusy] = useState(false);
  const credits = job.credits;
  const long = job.status === 'waiting_human' && job.gateReason === 'long_video';
  if (!credits && job.pool !== 'video') return null;
  async function updateTask(confirm = false) {
    if (busy) return;
    setBusy(true);
    try {
      if (confirm) await client.confirmDuration(job.id);
      else await client.cancelJob(job.id);
    } catch (error) {
      report(error);
    } finally {
      refresh();
      setBusy(false);
    }
  }
  return (
    <View style={s.stack}>
      {long && (
        <>
          <Text style={[s.meta, { color: c.text }]}>
            视频超过 120 分钟，继续采集可能需要较多时间和存储空间，不会自动扣分。
          </Text>
          <Button disabled={busy} title="确认继续采集" onPress={() => void updateTask(true)} />
        </>
      )}
      {credits && (
        <Text accessibilityLiveRegion="polite" style={[s.meta, { color: c.text }]}>
          预估 {credits.estimated} 分 · 预留 {credits.reserved} 分 · 已消耗 {credits.consumed} 分
        </Text>
      )}
      {!['failed', 'completed', 'canceled'].includes(job.status) && (
        <>
          {credits && credits.reserved > 0 && (
            <Text style={[s.meta, { color: c.muted }]}>中止后退回当前预留，已消耗的积分不变。</Text>
          )}
          <Button
            disabled={busy}
            title={busy ? '正在中止…' : '中止处理'}
            tone="danger"
            onPress={() => void updateTask()}
          />
        </>
      )}
    </View>
  );
}

export function Tasks({
  notified,
  docs,
  session,
  client,
  open,
  report,
}: {
  notified?: string;
  docs: ReadonlyMap<string, CloudDocument>;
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
        const active = item.credits?.activeService;
        const content = (
          <>
            <View style={s.row}>
              <Text style={[s.item, s.flex, { color: warning ? c.danger : c.accent }]}>
                {item.analysis ? '视频分析 · ' : item.id === notified ? '通知 · ' : ''}
                {active === 'asr'
                  ? '正在转写语音'
                  : active === 'flash'
                    ? 'Flash 总结中'
                    : active === 'pro'
                      ? 'Pro 总结中'
                      : item.status === 'waiting_human' && item.gateReason === 'long_video'
                        ? '等待时长确认'
                        : labels[item.status]}
              </Text>
              {completed ? <ArrowSquareOutIcon color={c.muted} size={20} /> : null}
            </View>
            <Text numberOfLines={2} style={[s.meta, { color: c.text }]}>
              {item.url.startsWith('clipopo://document/')
                ? docs.get(item.docId ?? item.url.slice('clipopo://document/'.length))?.title ||
                  '本地媒体'
                : item.url}
            </Text>
            <CreditDetails job={item} client={client} report={report} refresh={refresh} />
            {failed ? (
              <Text style={{ color: c.danger }}>
                {[failureLabel(item.failedStage), item.errorMessage || item.errorCode]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            ) : null}
            {item.degradedReasons?.length ? (
              <Text style={{ color: c.danger }}>
                {item.pool === 'video' ? '视频提示' : '部分媒体缺失'} ·{' '}
                {item.degradedReasons.join('、')}
              </Text>
            ) : null}
            <Text style={[s.meta, { color: c.muted }]}>
              {new Date(item.createdAt).toLocaleString()}
            </Text>
          </>
        );
        const style = [s.cell, { borderColor: c.line }];
        return completed ? (
          <Pressable style={style} accessibilityRole="button" onPress={() => open(item.docId)}>
            {content}
          </Pressable>
        ) : (
          <View style={style}>{content}</View>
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
