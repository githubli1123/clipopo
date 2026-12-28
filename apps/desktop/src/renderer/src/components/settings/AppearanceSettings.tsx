import { CheckCircleIcon } from '@phosphor-icons/react';
import { useId, type JSX, type ReactNode } from 'react';
import {
  defaultAppearance,
  fontSizes,
  lineHeights,
  type Appearance,
} from '../../appearance/preferences.js';
import { Button, SegmentedControl, Switch } from '../ui/index.js';
import styles from './AppearanceSettings.module.css';

export interface AppearanceProps {
  readonly appearance: Appearance;
  readonly onAppearanceChange: (patch: Partial<Appearance>) => void;
}

const themes = [
  ['light', '浅色'],
  ['dark', '深色'],
  ['system', '跟随系统'],
] as const;

function Row({
  name,
  hint,
  children,
}: {
  name: string;
  hint: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className={styles.row}>
      <div>
        <div className={styles.name}>{name}</div>
        <div className={styles.hint}>{hint}</div>
      </div>
      {children}
    </div>
  );
}

export function AppearanceSettings({
  appearance,
  onAppearanceChange: update,
}: AppearanceProps): JSX.Element {
  const id = useId();
  return (
    <div className={styles.panel}>
      <section>
        <h3>主题</h3>
        <div className={styles.themes} role="radiogroup" aria-label="主题">
          {themes.map(([mode, label]) => (
            <label className={styles.choice} key={mode}>
              <input
                type="radio"
                name={id}
                checked={appearance.theme === mode}
                onChange={() => update({ theme: mode })}
              />
              <span className={styles.preview} data-mode={mode} aria-hidden="true">
                <span />
                <span />
              </span>
              <span>{label}</span>
              {appearance.theme === mode && <CheckCircleIcon size={16} aria-hidden="true" />}
            </label>
          ))}
        </div>
      </section>
      <section>
        <h3>布局与阅读</h3>
        <div className={styles.group}>
          <Row name="界面密度" hint="调整文档列表和设置导航的行高。">
            <SegmentedControl
              label="界面密度"
              options={[
                ['compact', '紧凑'],
                ['standard', '标准'],
                ['comfortable', '宽松'],
              ]}
              value={appearance.density}
              onChange={(density) => update({ density })}
            />
          </Row>
          <Row name="正文排版" hint="阅读与编辑使用相同的字号和行高。">
            <div className={styles.sizes}>
              <select
                aria-label="正文字号"
                value={appearance.fontSize}
                onChange={(e) => update({ fontSize: Number(e.target.value) })}
              >
                {fontSizes.map((size) => (
                  <option key={size} value={size}>
                    {size} px
                  </option>
                ))}
              </select>
              <select
                aria-label="正文行高"
                value={appearance.lineHeight}
                onChange={(e) => update({ lineHeight: Number(e.target.value) })}
              >
                {lineHeights.map((height) => (
                  <option key={height} value={height}>
                    {height} 倍
                  </option>
                ))}
              </select>
            </div>
          </Row>
          <Row name="阅读宽度" hint="宽屏适合查看表格和长代码。">
            <SegmentedControl
              label="阅读宽度"
              options={[
                ['standard', '标准'],
                ['wide', '宽屏'],
              ]}
              value={appearance.wide ? 'wide' : 'standard'}
              onChange={(v) => update({ wide: v === 'wide' })}
            />
          </Row>
          <Row name="显示迷你目录" hint="在正文左侧显示章节导航。">
            <Switch
              label="显示迷你目录"
              checked={appearance.miniToc}
              onChange={(miniToc) => update({ miniToc })}
            />
          </Row>
          <Row name="列表悬停预览" hint="停留或聚焦列表项时显示文档信息和任务进度。">
            <Switch
              label="列表悬停预览"
              checked={appearance.hoverPreview}
              onChange={(hoverPreview) => update({ hoverPreview })}
            />
          </Row>
        </div>
      </section>
      <section>
        <h3>动态效果</h3>
        <div className={styles.group}>
          <Row name="减少动态效果" hint="关闭时仍遵循系统的减少动态效果设置。">
            <Switch
              label="减少动态效果"
              checked={appearance.reduceMotion}
              onChange={(reduceMotion) => update({ reduceMotion })}
            />
          </Row>
        </div>
      </section>
      <div className={styles.footer}>
        <span>更改会自动保存在此设备上。</span>
        <Button onClick={() => update(defaultAppearance)}>恢复默认外观</Button>
      </div>
    </div>
  );
}
