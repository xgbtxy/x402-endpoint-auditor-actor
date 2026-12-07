import { z } from 'zod';

export const HttpUrlSchema = z
  .string()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), 'Only http/https URLs are allowed');

export const InputSchema = z.object({
  urls: z.array(HttpUrlSchema).min(1).max(50),
  probePaidRoutes: z.boolean().default(true),
  checkMcp: z.boolean().default(true),
  timeoutMs: z.number().int().min(1000).max(60000).default(10000),
  maxTotalChargeUsd: z.number().min(0).max(100).optional(),
});

export type AuditInput = z.infer<typeof InputSchema>;

export type CheckStatus = 'pass' | 'warn' | 'fail';

export interface Check {
  id: string;
  title: string;
  status: CheckStatus;
  weight: number;
  detail: string;
  remediation?: string;
}

export type Grade = 'A' | 'B' | 'C' | 'D' | 'F';
export type AuditStatus = 'audited' | 'blocked' | 'unreachable';

export type ChargeEventName = 'actor-start' | 'manifest-checked' | 'endpoint-audited';

export interface ChargeRecord {
  eventName: ChargeEventName;
  count: number;
  unitPriceUsd: number;
  totalUsd: number;
  mode: 'apify' | 'local-fallback';
}

export interface EndpointReport {
  url: string;
  origin: string;
  status: AuditStatus;
  readinessScore: number;
  grade: Grade;
  checks: Check[];
  manifestFound: boolean;
  extensionsDetected: string[];
  charged: { manifestChecked: boolean; endpointAudited: boolean };
  auditedAt: string;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
