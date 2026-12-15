import { Injectable } from '@nestjs/common';
import type { CalcResult, Location, TaxDirection, CalcLineIn } from './tax-rules';

export interface CalcRequest { date: string; direction: TaxDirection; partyId?: string | null; shipTo: Location; lines: CalcLineIn[]; currency?: string }

/** Optional external engine (Avalara-style). Register an implementation at startup; companies opt in through tax settings. */
export interface TaxProvider { id: string; calculate(companyId: string, req: CalcRequest): Promise<Omit<CalcResult, 'provider'>> }

@Injectable()
export class TaxProviderRegistry {
  private readonly providers = new Map<string, TaxProvider>();
  register(p: TaxProvider) { if (p.id === 'internal') throw new Error('"internal" is reserved'); this.providers.set(p.id, p); }
  get(id: string) { return this.providers.get(id); }
  list() { return ['internal', ...this.providers.keys()]; }
}
