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
  if (/confirm you.{0,4}re not a bot|confirm you are not a bot/i.test(raw)) {
    return `${fallbackLabel}失败：当前网络环境触发了目标站点的安全验证或访问限制，请在「设置 → 浏览器与站点登录」登录该站点后重试，或检查当前网络连接配置`;
  }
  if (/Sign in to confirm|login required|Private video|members-only|cookies/i.test(raw)) {
    return `${fallbackLabel}失败：该视频需要登录凭证，请在「设置 → 浏览器与站点登录」登录对应站点后重试`;
  }
  if (/HTTP Error 412/i.test(raw)) {
    return `${fallbackLabel}失败：触发目标站点安全验证（HTTP 412），请先在「设置 → 浏览器与站点登录」打开对应站点完成验证后重试`;
  }
  if (/HTTP Error 403/i.test(raw)) {
    return `${fallbackLabel}失败：访问被拒绝（HTTP 403），可能是链接失效、需要登录或受防盗链限制`;
  }
  if (/ProxyError|Unable to connect to proxy|timed out|Connection reset|EOF occurred/i.test(raw)) {
    return `${fallbackLabel}失败：网络连接异常，请检查当前网络或「设置 → 视频与采集 → 网络代理」配置`;
  }
  if (/geo[- ]?restrict|not available in your country/i.test(raw)) {
    return `${fallbackLabel}失败：该视频受目标站点地区版权限制，当前网络环境无法访问`;
  }
  if (/ffmpeg is not installed|ffprobe.*not found/i.test(raw)) {
    return `${fallbackLabel}失败：未检测到 ffmpeg/ffprobe，请在「设置 → 工具链」检查配置`;
  }
  const snippet = raw.split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0, 220);
  return snippet ? `${fallbackLabel}失败：${snippet}` : `${fallbackLabel}失败`;
}
