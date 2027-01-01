import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { MediaAsset, VideoAnalysisMode } from '@clipopo/shared';
import { requireBridge, runGuarded } from '../hooks/clipopoAppActions.js';
import { Button } from './ui/index.js';

interface AnalysisScope {
  docId: string;
  hasTimeline: boolean;
  hasPreviews: boolean;
  showToast: (message: string) => void;
  onResult: (docId: string) => void;
}

export const VideoAnalysisScope = createContext<AnalysisScope | null>(null);
const actions = [
  ['transcript', '语音转写'],
  ['flash', 'Flash 总结'],
  ['pro', 'Pro 总结'],
  ['frames', '提取关键帧'],
] as const;

export function VideoAnalysisActions({ media }: { media: MediaAsset }) {
  const scope = useContext(VideoAnalysisScope);
  const [preparing, setPreparing] = useState<VideoAnalysisMode | null>(null);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (preparing) return;
    const trigger = returnFocus.current;
    returnFocus.current = null;
    if (trigger?.isConnected && document.activeElement === document.body) trigger.focus();
  }, [preparing]);
  if (!scope || media.role === 'decorative') return null;
  const canSummarize =
    scope.hasTimeline || (media.kind !== 'audio' && (Boolean(media.blobHash) || scope.hasPreviews));
  if (!media.blobHash && (!media.durationSec || !canSummarize)) return null;
  const analyze = async (mode: VideoAnalysisMode, trigger: HTMLButtonElement) => {
    returnFocus.current = trigger;
    setPreparing(mode);
    await runGuarded(
      async () => {
        const res = await requireBridge().analyzeVideo({
          docId: scope.docId,
          mediaId: media.id,
          mode,
        });
        if (!res.ok) return scope.showToast(res.error.message);
        if (!res.value) return;
        scope.showToast(res.value.message);
        if (res.value.docId && trigger.isConnected) scope.onResult(res.value.docId);
      },
      scope.showToast,
      undefined,
    );
    setPreparing(null);
  };
  return (
    <span className="prose-media-meta" role="group" aria-label="视频分析">
      {actions.map(([mode, label]) => {
        if ((mode === 'flash' || mode === 'pro') && !canSummarize) return null;
        if (mode === 'frames' && (!media.blobHash || media.kind === 'audio')) return null;
        if (mode === 'transcript' && !media.blobHash) return null;
        return (
          <Button
            key={mode}
            busy={preparing === mode}
            disabled={!!preparing}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void analyze(mode, event.currentTarget);
            }}
          >
            {label}
          </Button>
        );
      })}
      <span role="status">
        {preparing
          ? '正在准备素材并预估积分…'
          : !media.blobHash && scope.hasPreviews && !scope.hasTimeline
            ? '仅总结笔记中的画面，不含对白。'
            : scope.hasTimeline
              ? '已有字幕，可直接总结。'
              : media.kind === 'audio'
                ? '请先转写，再选择总结。'
                : '转写前会确认积分。也可以只总结画面。'}
      </span>
    </span>
  );
}
