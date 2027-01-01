import { classifyClipUrl, extractHttpUrlsFromBatchInput } from '@clipopo/shared';
import { VideoIcon, XIcon } from '@phosphor-icons/react';
import { useState, type FormEvent, type JSX, type ReactNode } from 'react';
import type { ClipEnqueueResult, DocsCreateNoteInput } from '../../../shared/ipc.js';
import { toErrorMessage } from '../hooks/clipopoAppActions.js';
import { DuplicateBookmarkDialog, type ResolveDuplicate } from './DuplicateBookmarkDialog.js';
import { Button, Dialog, IconButton, Input, SegmentedControl, TextArea } from './ui/index.js';
import styles from './CaptureModal.module.css';

interface CaptureModalProps {
  readonly activeTaskCount: number;
  readonly readOnly?: boolean;
  readonly toast?: ReactNode;
  readonly onClose: () => void;
  readonly onEnqueueClips: (urls: string[]) => Promise<ClipEnqueueResult>;
  readonly onResolveDuplicate: ResolveDuplicate;
  readonly onEnqueueVideoUrls: (urls: string[]) => Promise<ClipEnqueueResult['duplicates'] | null>;
  readonly onPickAndImportLocalVideos: () => Promise<boolean>;
  readonly onCreateNote: (input: DocsCreateNoteInput) => Promise<boolean>;
}

const tabs = [
  ['clip', '链接剪藏'],
  ['video', '本地媒体'],
  ['note', '新建笔记'],
] as const;

export function CaptureModal(props: CaptureModalProps): JSX.Element {
  const {
    activeTaskCount,
    onClose,
    onEnqueueClips,
    onEnqueueVideoUrls,
    onPickAndImportLocalVideos,
    onCreateNote,
  } = props;
  const [tab, setTab] = useState<(typeof tabs)[number][0]>('clip');
  const [urlInput, setUrlInput] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [duplicates, setDuplicates] = useState<ClipEnqueueResult['duplicates']>([]);
  const [noteTitle, setNoteTitle] = useState('');

  const detectedUrls = extractHttpUrlsFromBatchInput(urlInput);
  const videoUrls: string[] = [];
  const articleUrls: string[] = [];
  for (const url of detectedUrls) {
    (classifyClipUrl(url).kind === 'video' ? videoUrls : articleUrls).push(url);
  }

  async function handleClipSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (submitting || props.readOnly) return;
    if (!detectedUrls.length) {
      setUrlError('未识别到有效链接。请粘贴以 http 或 https 开头的网址。');
      return;
    }
    setUrlError(null);
    setSubmitting(true);
    try {
      const [articles, videos] = await Promise.allSettled([
        articleUrls.length ? onEnqueueClips(articleUrls) : null,
        videoUrls.length ? onEnqueueVideoUrls(videoUrls) : [],
      ]);
      const result = articles.status === 'fulfilled' ? articles.value : null;
      const failed =
        articles.status === 'rejected'
          ? [...articleUrls]
          : (result?.failed ?? []).map(({ url }) => url);
      if (videos.status === 'rejected' || !videos.value) failed.push(...videoUrls);
      if (failed.length) {
        const reason =
          articles.status === 'rejected'
            ? toErrorMessage(articles.reason)
            : (result?.failed?.[0]?.error ??
              (videos.status === 'rejected' ? toErrorMessage(videos.reason) : ''));
        if (failed.length !== detectedUrls.length) setUrlInput(failed.join('\n'));
        setUrlError(`${failed.length} 条链接未加入队列，可重试。${reason}`);
      }
      const matches = [
        ...(result?.duplicates ?? []),
        ...(videos.status === 'fulfilled' ? (videos.value ?? []) : []),
      ];
      if (matches.length) setDuplicates(matches);
      else if (!failed.length) onClose();
    } finally {
      setSubmitting(false);
    }
  }

  async function submit(action: () => Promise<boolean>): Promise<void> {
    if (submitting || props.readOnly) return;
    setSubmitting(true);
    try {
      if (await action()) onClose();
    } finally {
      setSubmitting(false);
    }
  }

  function handleNoteSubmit(event: FormEvent) {
    event.preventDefault();
    const title = noteTitle.trim();
    if (title)
      void submit(() =>
        onCreateNote({
          title,
          contentMd: `# ${title}\n\n在此开始记录你的想法...`,
          tags: [],
        }),
      );
  }

  function finishDuplicates() {
    if (urlError) setDuplicates([]);
    else onClose();
  }

  const current = duplicates[0];
  if (current) {
    return (
      <DuplicateBookmarkDialog
        key={current.url}
        item={current}
        remaining={duplicates.length}
        readOnly={Boolean(props.readOnly)}
        onResolve={props.onResolveDuplicate}
        onNext={() =>
          duplicates.length > 1 ? setDuplicates(duplicates.slice(1)) : finishDuplicates()
        }
        onClose={finishDuplicates}
      />
    );
  }

  const cancel = (
    <Button onClick={onClose} disabled={submitting}>
      取消
    </Button>
  );
  return (
    <Dialog
      label="采集与新建"
      onClose={() => {
        if (!submitting) onClose();
      }}
      toast={props.toast}
    >
      <div className={styles.content}>
        <header className={styles.header}>
          <h2>采集与新建</h2>
          <IconButton icon={XIcon} label="关闭采集" onClick={onClose} disabled={submitting} />
        </header>
        <SegmentedControl
          label="采集方式"
          options={tabs}
          stretch
          disabled={submitting}
          value={tab}
          onChange={setTab}
        />
        {props.readOnly && <p role="status">已离线，联网后可继续提交。</p>}
        {tab === 'clip' ? (
          <form onSubmit={(e) => void handleClipSubmit(e)}>
            <TextArea
              label="网页、视频链接或分享文案"
              rows={4}
              data-initial-focus
              required
              readOnly={submitting}
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                if (urlError) setUrlError(null);
              }}
              placeholder="粘贴一段分享文案，或每行输入一个链接"
              error={urlError}
              hint={
                detectedUrls.length
                  ? `已识别 ${articleUrls.length} 条网页链接、${videoUrls.length} 条视频链接${activeTaskCount ? `，队列中已有 ${activeTaskCount} 项` : ''}。`
                  : '可同时提交网页和视频链接，视频将生成视频笔记。'
              }
            />
            <div className={styles.actions}>
              {cancel}
              <Button type="submit" variant="primary" busy={submitting} disabled={props.readOnly}>
                {detectedUrls.length > 1 ? `加入队列（${detectedUrls.length}）` : '开始后台采集'}
              </Button>
            </div>
          </form>
        ) : tab === 'video' ? (
          <div className={styles.section}>
            <p>
              选择本地视频或音频文件，保存到本机并生成笔记。 笔记、封面和不超过 25 MiB
              的媒体文件会同步到云端。
            </p>
            <div className={styles.actions}>
              {cancel}
              <Button
                variant="primary"
                icon={VideoIcon}
                disabled={props.readOnly}
                busy={submitting}
                onClick={() => void submit(onPickAndImportLocalVideos)}
              >
                选择视频或音频
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleNoteSubmit}>
            <Input
              label="笔记标题"
              type="text"
              required
              readOnly={submitting}
              value={noteTitle}
              onChange={(e) => setNoteTitle(e.target.value)}
              placeholder="例如，架构设计思考"
            />
            <div className={styles.actions}>
              {cancel}
              <Button
                type="submit"
                variant="primary"
                disabled={props.readOnly || !noteTitle.trim()}
                busy={submitting}
              >
                创建笔记
              </Button>
            </div>
          </form>
        )}
      </div>
    </Dialog>
  );
}
