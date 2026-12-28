import {
  BookOpenIcon,
  CopyIcon,
  FileTextIcon,
  GearIcon,
  InfoIcon,
  LinkIcon,
  ListIcon,
  NotePencilIcon,
  SidebarSimpleIcon,
  XIcon,
} from '@phosphor-icons/react';
import { useState, type JSX } from 'react';
import {
  Button,
  Dialog,
  DropdownMenu,
  IconButton,
  Input,
  Popover,
  SegmentedControl,
  Switch,
  TextArea,
} from '../components/ui/index.js';
import styles from './ComponentGallery.module.css';

const densityOptions = [
  ['compact', '紧凑'],
  ['standard', '标准'],
  ['comfortable', '宽松'],
] as const;

function Specimen({ scheme }: { scheme: 'light' | 'dark' }): JSX.Element {
  const [density, setDensity] = useState<(typeof densityOptions)[number][0]>('standard');
  const [outline, setOutline] = useState(true);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('窗边的阅读清单');
  const [draft, setDraft] = useState(title);
  const [url, setUrl] = useState('clipopo');
  const [status, setStatus] = useState('仅在此页预览');
  function edit() {
    setDraft(title);
    setEditing(true);
  }
  return (
    <section data-overlay-root className={styles.sample} style={{ colorScheme: scheme }}>
      <div className={styles.toolbar}>
        <h2>{scheme === 'light' ? '浅色' : '深色'}</h2>
        <div className={styles.actions}>
          <IconButton
            icon={SidebarSimpleIcon}
            panel="right"
            label="显示目录"
            aria-pressed={outline}
            onClick={() => setOutline(!outline)}
          />
          <Popover
            label="文档信息"
            trigger={(props) => <IconButton {...props} icon={InfoIcon} label="文档信息" />}
          >
            {(close) => (
              <div className={styles.stack}>
                <strong>{title}</strong>
                <span>笔记 · 仅在此页预览</span>
                <Button onClick={close}>关闭</Button>
              </div>
            )}
          </Popover>
          <DropdownMenu
            label="更多操作"
            groups={[
              [
                { label: '重命名', icon: NotePencilIcon, onSelect: edit },
                { label: '复制来源链接', icon: CopyIcon, disabled: true, onSelect: () => {} },
              ],
              [
                {
                  label: '显示目录',
                  icon: ListIcon,
                  checked: outline,
                  onSelect: () => setOutline(!outline),
                },
              ],
            ]}
          />
        </div>
      </div>
      <div className={styles.paper}>
        <div className={styles.document}>
          <FileTextIcon size={18} />
          <div>
            <strong>{title}</strong>
            <span role="status">{status}</span>
          </div>
          <Button icon={NotePencilIcon} onClick={edit}>
            编辑
          </Button>
        </div>
        <h3>布局与阅读</h3>
        <div className={styles.group}>
          <div className={styles.row}>
            <span>界面密度</span>
            <SegmentedControl
              label="界面密度"
              value={density}
              options={densityOptions}
              onChange={setDensity}
            />
          </div>
          <div className={styles.row}>
            <span>显示目录</span>
            <Switch label="显示目录" checked={outline} onChange={setOutline} />
          </div>
        </div>
        <h3>输入与反馈</h3>
        <div className={styles.stack}>
          <Input
            label="来源链接"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            error={/^https?:\/\/.+/i.test(url) ? undefined : '请输入包含 http 或 https 的链接。'}
            hint="格式正确"
          />
          <TextArea label="摘要" rows={3} defaultValue="收集那些值得回头再读的文章。" />
        </div>
        <div className={styles.footer}>
          <IconButton label="设置不可用" disabled icon={GearIcon} />
          <Button busy icon={LinkIcon}>
            保存中
          </Button>
          <Button
            variant="primary"
            icon={BookOpenIcon}
            onClick={() => setStatus('已在本页预览，下次打开会恢复示例。')}
          >
            预览
          </Button>
        </div>
      </div>
      {editing && (
        <Dialog label="重命名笔记" onClose={() => setEditing(false)}>
          <form
            className={styles.stack}
            onSubmit={(event) => {
              event.preventDefault();
              if (!draft.trim()) return;
              setTitle(draft.trim());
              setEditing(false);
            }}
          >
            <div className={styles.toolbar}>
              <h2>重命名笔记</h2>
              <IconButton label="关闭" icon={XIcon} onClick={() => setEditing(false)} />
            </div>
            <Input
              label="笔记标题"
              data-initial-focus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <div className={styles.actions}>
              <Button onClick={() => setEditing(false)}>取消</Button>
              <Button type="submit" variant="primary" disabled={!draft.trim()}>
                完成
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  );
}

export default function ComponentGallery(): JSX.Element {
  return (
    <main className={styles.gallery}>
      <header>
        <h1>组件预览</h1>
        <p>两组示例可以独立操作。试试键盘聚焦、菜单和弹窗。这里的更改不会写入资料库。</p>
      </header>
      <div className={styles.columns}>
        <Specimen scheme="light" />
        <Specimen scheme="dark" />
      </div>
    </main>
  );
}
