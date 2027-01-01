import { AppException, MAX_CLOUD_BLOB_BYTES, createAppError } from '@clipopo/shared';

function describeFileFailure(reason: string) {
  if (/^http_\d{3}$/.test(reason)) return '读取原片时站点返回 HTTP ' + reason.slice(5);
  switch (reason) {
    case 'oversized':
      return '原片超过云端单文件上限 ' + String(MAX_CLOUD_BLOB_BYTES / 1024 / 1024) + ' MiB';
    case 'invalid_mime':
      return '站点未返回可用的视频文件';
    case 'network_error':
      return '读取原片时网络请求失败';
    case 'unsafe_url':
      return '原片地址不符合云端网络安全要求';
    case 'invalid_redirect':
    case 'redirect_limit':
      return '原片地址重定向异常';
    case 'empty_body':
      return '原片内容为空或未能完整读取';
    default:
      return '播放器未提供可归档的原片';
  }
}

export class VideoMaterialUnavailable extends AppException {
  constructor(message = '公开页面没有可用的音视频播放器，请在电脑上重新采集。') {
    super(createAppError('INVALID_INPUT', message));
  }

  static withoutTimeline(reason = '') {
    return new VideoMaterialUnavailable(
      describeFileFailure(reason) + '，也未取得可用字幕或画面。请在电脑上重新采集。',
    );
  }
}
