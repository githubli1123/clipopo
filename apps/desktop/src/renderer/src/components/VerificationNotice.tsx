import { GlobeIcon } from '@phosphor-icons/react';
import { useState } from 'react';
import { useVerificationExpired } from '../hooks/useVerificationExpired.js';
import type { ClipTaskDto, VerifyTask } from '../../../shared/ipc.js';
import type { ClipQueueState } from '../hooks/useClipQueue.js';
import { domainLabelFromUrl } from '../utils/markdown.js';
import { Button } from './ui/index.js';
import styles from './ReadOnlyNotice.module.css';

export function VerificationActions({
  task,
  onVerify,
}: {
  task: ClipTaskDto;
  onVerify: ClipQueueState['verifyClipTask'];
}) {
  const [busy, setBusy] = useState<VerifyTask['action']>();
  async function verify(action: 'takeover' | 'resume') {
    if (busy) return;
    setBusy(action);
    try {
      await onVerify({ taskId: task.id, action });
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <>
      <Button
        icon={GlobeIcon}
        variant={task.error ? 'primary' : 'secondary'}
        busy={busy === 'takeover'}
        disabled={!!busy}
        onClick={() => void verify('takeover')}
      >
        重新打开网页
      </Button>
      {!task.error && (
        <Button
          variant="primary"
          busy={busy === 'resume'}
          disabled={!!busy}
          onClick={() => void verify('resume')}
        >
          继续采集
        </Button>
      )}
    </>
  );
}

export function VerificationNotice({
  queue,
}: {
  queue: Pick<ClipQueueState, 'tasks' | 'activeTaskId' | 'verifyClipTask'>;
}) {
  const task = queue.tasks.find((t) => t.stage === 'waiting_user' && t.verificationPageClosed);
  const deadline = task?.verificationExpiresAt;
  const expired = useVerificationExpired(deadline);
  if (!task || !deadline || expired || task.id === queue.activeTaskId) return null;
  const site = domainLabelFromUrl(task.url, 'article_clip').label;
  return (
    <div className={styles.verification}>
      <span role="status">
        {task.error
          ? site + ' · ' + task.error
          : `已看到 ${site} 的${task.video ? '视频' : '正文'}了吗？`}
        请在 {new Date(deadline).toLocaleTimeString()} 前{task.error ? '完成验证' : '继续采集'}。
      </span>
      <VerificationActions key={task.id} task={task} onVerify={queue.verifyClipTask} />
    </div>
  );
}
