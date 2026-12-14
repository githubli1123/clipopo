import { z } from 'zod';

export const DevicePlatformSchema = z.enum([
  'desktop_win',
  'desktop_mac',
  'desktop_linux',
  'web',
  'mobile',
  'extension',
]);

export type DevicePlatform = z.infer<typeof DevicePlatformSchema>;

export const RegisterRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(8).max(128),
  deviceName: z.string().min(1).max(100),
  platform: DevicePlatformSchema,
  inviteCode: z.string().min(1).max(128).optional(),
});

export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(128),
  deviceId: z.string().min(1).max(128).optional(),
  deviceName: z.string().min(1).max(100),
  platform: DevicePlatformSchema,
});

export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const UserProfileSchema = z.object({
  id: z.string().min(1),
  email: z.email(),
  createdAt: z.string().min(1),
});

export type UserProfile = z.infer<typeof UserProfileSchema>;

export const DeviceInfoSchema = z.object({
  id: z.string().min(1),
  userId: z.string().min(1),
  name: z.string().min(1),
  platform: DevicePlatformSchema,
  lastSeenAt: z.string().min(1),
  createdAt: z.string().min(1),
});

export type DeviceInfo = z.infer<typeof DeviceInfoSchema>;

export const AuthSessionResponseSchema = z.object({
  accessToken: z.string().min(1),
  user: UserProfileSchema,
  device: DeviceInfoSchema,
});

export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;
