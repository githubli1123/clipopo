import { ClipJobNotificationSchema } from '@clipopo/shared';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { z } from 'zod';
import type { MobileClient } from './api';

const projectId =
  Constants.easConfig?.projectId ??
  z.object({ projectId: z.uuid() }).safeParse(Constants.expoConfig?.extra?.eas).data?.projectId;

Notifications.setNotificationHandler({
  handleNotification(notification) {
    const valid = ClipJobNotificationSchema.safeParse(notification.request.content.data).success;
    return Promise.resolve({
      shouldShowBanner: valid,
      shouldShowList: valid,
      shouldPlaySound: false,
      shouldSetBadge: false,
    });
  },
});

async function requestToken() {
  if (typeof projectId !== 'string' || !projectId)
    throw new Error('此安装包尚未配置 Expo 项目，暂时无法开启通知。可在任务页查看进度。');
  if (Platform.OS === 'android')
    await Notifications.setNotificationChannelAsync('clip-jobs', {
      name: '剪藏任务',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  const permission = await Notifications.requestPermissionsAsync();
  if (!permission.granted) throw new Error('请在系统设置中允许 Clipopo 发送通知');
  return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
}

export function useTaskNotifications(
  client: MobileClient,
  show: (id: string) => void,
  report: (error: unknown) => void,
) {
  const [enabled, setEnabled] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    function handle(response: Notifications.NotificationResponse) {
      const result = ClipJobNotificationSchema.safeParse(
        response.notification.request.content.data,
      );
      Notifications.clearLastNotificationResponse();
      if (result.success) show(result.data.jobId);
    }
    const response = Notifications.addNotificationResponseReceivedListener(handle);
    const initial = Notifications.getLastNotificationResponse();
    if (initial) handle(initial);
    return () => response.remove();
  }, [show]);

  const read = useCallback(async () => {
    if (writing.current) return;
    const revision = ++generation.current;
    const registered = await client.pushState();
    if (revision !== generation.current) return;
    const granted = registered && (await Notifications.getPermissionsAsync()).granted;
    if (revision !== generation.current) return;
    if (registered && !granted) {
      await client.setPush({ enabled: false });
      if (revision === generation.current) setEnabled(false);
    } else setEnabled(registered);
  }, [client]);

  useEffect(() => {
    const check = () => void read().catch(report);
    check();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => {
      generation.current++;
      subscription.remove();
    };
  }, [read, report]);

  async function change(next: boolean) {
    if (writing.current) return;
    generation.current++;
    writing.current = true;
    setSaving(true);
    try {
      const preference = next
        ? { enabled: true as const, token: await requestToken() }
        : { enabled: false as const };
      setEnabled(undefined);
      await client.setPush(preference);
      setEnabled(next);
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  return {
    enabled,
    saving,
    toggle: () => (enabled === undefined ? read() : change(!enabled)),
    async disconnect() {
      if (writing.current) throw new Error('正在保存通知设置，请稍后退出');
      if (enabled !== false) await change(false);
      Notifications.clearLastNotificationResponse();
    },
  };
}
