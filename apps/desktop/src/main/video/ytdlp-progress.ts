const DOWNLOAD_PROGRESS_RE =
  /\[download\]\s+(\d+(?:\.\d+)?%)(?:\s+of\s+(~?\S+))?(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?/i;

export function parseYtDlpProgressLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const match = DOWNLOAD_PROGRESS_RE.exec(trimmed);
  if (match?.[1]) {
    const details = [match[2], match[3]].filter((part): part is string => Boolean(part));
    return details.length > 0
      ? `正在下载 ${match[1]}（${details.join(' · ')}）`
      : `正在下载 ${match[1]}`;
  }
  if (/^\[Merger\]\s+Merging formats/i.test(trimmed)) {
    return '正在合并音视频流...';
  }
  if (/^\[ExtractAudio\]/i.test(trimmed)) {
    return '正在提取音轨...';
  }
  return null;
}

export function formatYtDlpError(stderr: string, fallbackLabel: string): string {
  const raw = stderr.trim();
  if (/DRM protected|This video is DRM/i.test(raw)) {
    return `${fallbackLabel}失败：视频受 DRM 加密保护，暂不支持自动下载`;
  }
  if (/Sign in to confirm|login required|cookies/i.test(raw)) {
    return `${fallbackLabel}失败：该视频需要登录凭证，请前往「设置 → 内置浏览器与站点 Cookie」登录后重试`;
  }
  if (/HTTP Error 412/i.test(raw)) {
    return `${fallbackLabel}失败：触发站点风控（HTTP 412），请先在「设置 → 内置浏览器与站点 Cookie」打开对应站点完成验证后重试`;
  }
  if (/HTTP Error 403/i.test(raw)) {
    return `${fallbackLabel}失败：访问被拒绝（HTTP 403），可能是链接失效、需要登录或受防盗链限制`;
  }
  if (/ProxyError|Unable to connect to proxy|timed out|Connection reset|EOF occurred/i.test(raw)) {
    return `${fallbackLabel}失败：网络连接或代理异常，请检查「设置 → 视频与采集 → 网络代理」`;
  }
  if (/geo[- ]?restrict|not available in your country/i.test(raw)) {
    return `${fallbackLabel}失败：该视频受地区限制，可在「设置 → 视频与采集 → 网络代理」中配置代理后重试`;
  }
  if (/ffmpeg is not installed|ffprobe.*not found/i.test(raw)) {
    return `${fallbackLabel}失败：未检测到 ffmpeg/ffprobe，请在「设置 → 工具链」检查配置`;
  }
  const snippet = raw.split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0, 220);
  return snippet ? `${fallbackLabel}失败：${snippet}` : `${fallbackLabel}失败`;
}
