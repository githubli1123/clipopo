import { z } from 'zod';

export const BrowserCookieSiteSchema = z.object({
  domain: z.string().min(1),
  cookieCount: z.number().int().nonnegative(),
});

export type BrowserCookieSite = z.infer<typeof BrowserCookieSiteSchema>;

export const BrowserOpenWindowInputSchema = z.object({
  url: z.string().min(1).max(2000),
});

export type BrowserOpenWindowInput = z.infer<typeof BrowserOpenWindowInputSchema>;

export const BrowserClearCookiesInputSchema = z.object({
  domain: z.string().min(1).max(255).optional(),
});

export type BrowserClearCookiesInput = z.infer<typeof BrowserClearCookiesInputSchema>;

export const BrowserClearCookiesResultSchema = z.object({
  removedCount: z.number().int().nonnegative(),
});

export type BrowserClearCookiesResult = z.infer<typeof BrowserClearCookiesResultSchema>;
