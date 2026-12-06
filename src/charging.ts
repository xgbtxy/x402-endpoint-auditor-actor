import { Actor } from 'apify';
import type { ChargeEventName, ChargeRecord } from './types.js';

export const PPE_PRICES_USD: Record<ChargeEventName, number> = {
  'actor-start': 0.002,
  'manifest-checked': 0.005,
  'endpoint-audited': 0.02,
};

export interface ChargeClient {
  charge: (options: { eventName: string; count?: number }) => Promise<unknown>;
}

export class ChargeTracker {
  private readonly records: ChargeRecord[] = [];
  private readonly client: ChargeClient;

  constructor(client?: ChargeClient) {
    this.client = client ?? { charge: async (options) => Actor.charge(options) };
  }

  /** Charges via Apify, falling back to a local ledger outside Apify Cloud. */
  async safeCharge(eventName: ChargeEventName, count = 1): Promise<ChargeRecord> {
    if (count <= 0) throw new Error(`Charge count must be positive, received ${count}`);
    const unitPriceUsd = PPE_PRICES_USD[eventName];
    let mode: 'apify' | 'local-fallback' = 'apify';
    try {
      await this.client.charge({ eventName, count });
    } catch {
      mode = 'local-fallback';
    }
    const record: ChargeRecord = {
      eventName,
      count,
      unitPriceUsd,
      totalUsd: Number((unitPriceUsd * count).toFixed(6)),
      mode,
    };
    this.records.push(record);
    return record;
  }

  getRecords(): ChargeRecord[] {
    return [...this.records];
  }

  countOf(eventName: ChargeEventName): number {
    return this.records.filter((r) => r.eventName === eventName).reduce((a, r) => a + r.count, 0);
  }

  getTotalChargedUsd(): number {
    return Number(this.records.reduce((a, r) => a + r.totalUsd, 0).toFixed(6));
  }
}
