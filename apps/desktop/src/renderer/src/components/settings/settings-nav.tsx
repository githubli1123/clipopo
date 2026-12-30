import {
  DevicesIcon,
  FoldersIcon,
  GlobeIcon,
  PaletteIcon,
  UserIcon,
  VideoIcon,
  WrenchIcon,
} from '@phosphor-icons/react';
import type { JSX } from 'react';

export type SettingsSectionId =
  'devices' | 'appearance' | 'account' | 'sync' | 'browser' | 'video' | 'toolchain';

export interface NavItemMeta {
  readonly id: SettingsSectionId;
  readonly group: 'prefs' | 'capture' | 'system' | 'footer';
  readonly label: string;
  readonly description: string;
  readonly keywords: string;
  readonly icon: JSX.Element;
}

export const NAV_ITEMS: readonly NavItemMeta[] = [
  {
    id: 'appearance',
    group: 'prefs',
    label: '外观',
    description: '选择此设备的主题、界面密度和阅读样式。',
    keywords: '主题 浅色 深色 跟随系统 字体 行高 密度 宽度 目录 预览 动画',
    icon: <PaletteIcon size={16} aria-hidden="true" />,
  },
  {
    id: 'browser',
    group: 'capture',
    label: '浏览器与站点登录',
    description: '管理登录态、人机验证凭证与访客 Cookie（图文与视频剪藏共享）。',
    keywords: 'cookie 登录 验证 哔哩哔哩 youtube 抖音 小红书 内置浏览器',
    icon: <GlobeIcon size={16} aria-hidden="true" />,
  },
  {
    id: 'video',
    group: 'capture',
    label: '视频与采集',
    description: '设置采集预设、资源使用限制、字幕缓存和网络代理。',
    keywords: '预设 画质 代理 proxy 字幕 缓存 阈值 安全阀',
    icon: <VideoIcon size={16} aria-hidden="true" />,
  },
  {
    id: 'sync',
    group: 'capture',
    label: '同步与镜像',
    description: '本地 Markdown 镜像、导入导出、媒体缓存清理与诊断上报。',
    keywords: 'obsidian notion markdown 镜像 导入 导出 备份 迁移 缓存 清理 诊断 黑匣子 上报',
    icon: <FoldersIcon size={16} aria-hidden="true" />,
  },
  {
    id: 'devices',
    group: 'system',
    label: '我的设备与接单顺位',
    description: '未指定电脑的网页任务会优先交给排在前面的在线电脑。关闭接单后仍可同步阅读。',
    keywords: '设备 电脑 主力 备用 顺序 接单 防休眠 手机 移除 改名 在线',
    icon: <DevicesIcon size={16} aria-hidden="true" />,
  },
  {
    id: 'toolchain',
    group: 'system',
    label: '工具链',
    description: 'ffmpeg、ffprobe、yt-dlp 与 JS 运行时状态检测和路径覆盖。',
    keywords: 'ffmpeg ffprobe yt-dlp deno node path 路径 检测',
    icon: <WrenchIcon size={16} aria-hidden="true" />,
  },
  {
    id: 'account',
    group: 'footer',
    label: '账号与云端',
    description: '登录、多设备账号记忆与云端服务地址。',
    keywords: '登录 注册 退出 账号 云端 同步 设备 密码',
    icon: <UserIcon size={16} aria-hidden="true" />,
  },
];

export const NAV_GROUPS: readonly {
  readonly key: 'prefs' | 'capture' | 'system';
  readonly label: string;
}[] = [
  { key: 'prefs', label: '偏好设置' },
  { key: 'capture', label: '采集与存储' },
  { key: 'system', label: '系统' },
];
