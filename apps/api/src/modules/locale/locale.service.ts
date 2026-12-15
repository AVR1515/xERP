import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';

export interface Currency { code: string; name: string; symbol: string; decimals: number }

/** Money rounds half-even ("banker's rounding") to the currency's decimals. */
Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

@Injectable()
export class LocaleService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  async listCurrencies(): Promise<Currency[]> {
    return (await this.pool.query('SELECT code, name, symbol, decimals FROM loc_currencies WHERE active ORDER BY code')).rows;
  }

  private async currency(code: string): Promise<Currency> {
    const r = await this.pool.query('SELECT code, name, symbol, decimals FROM loc_currencies WHERE code = $1 AND active', [code]);
    if (!r.rowCount) throw new BadRequestException(`Unknown currency ${code}`);
    return r.rows[0];
  }

  async listRates(companyId: string, filter: { from?: string; to?: string }) {
    const args: unknown[] = [companyId];
    let where = 'company_id = $1';
    if (filter.from) { args.push(filter.from); where += ` AND from_currency = $${args.length}`; }
    if (filter.to) { args.push(filter.to); where += ` AND to_currency = $${args.length}`; }
    const r = await this.pool.query(
      `SELECT id, from_currency, to_currency, to_char(rate_date, 'YYYY-MM-DD') AS rate_date, rate::text AS rate, source FROM loc_exchange_rates WHERE ${where} ORDER BY rate_date DESC, from_currency, to_currency LIMIT 500`,
      args,
    );
    return r.rows;
  }

  async setRate(companyId: string, input: { from: string; to: string; date: string; rate: string; source?: string }) {
    await this.currency(input.from);
    await this.currency(input.to);
    if (input.from === input.to) throw new BadRequestException('from and to currencies must differ');
    const rate = new Decimal(input.rate);
    if (!rate.isFinite() || rate.lte(0)) throw new BadRequestException('rate must be positive');
    const before = (await this.listRates(companyId, { from: input.from, to: input.to })).find((r) => r.rate_date === input.date);
    const id = uuidv7();
    await this.pool.query(
      `INSERT INTO loc_exchange_rates (id, company_id, from_currency, to_currency, rate_date, rate, source) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (company_id, from_currency, to_currency, rate_date) DO UPDATE SET rate = EXCLUDED.rate, source = EXCLUDED.source`,
      [id, companyId, input.from, input.to, input.date, rate.toFixed(10), input.source ?? 'manual'],
    );
    const after = (await this.listRates(companyId, { from: input.from, to: input.to })).find((r) => r.rate_date === input.date);
    await this.audit.record({ entity: 'exchange_rate', entityId: after?.id, action: before ? 'update' : 'create', before, after, companyId });
    return after;
  }

  /**
   * Rate to convert 1 `from` into `to` on `date`: the latest direct rate on or before the date,
   * otherwise the inverse of the latest opposite-direction rate. Returns null when none exists.
   */
  async findRate(companyId: string, from: string, to: string, date: string): Promise<{ rate: Decimal; date: string; inverse: boolean } | null> {
    if (from === to) return { rate: new Decimal(1), date, inverse: false };
    const direct = await this.pool.query(
      `SELECT to_char(rate_date, 'YYYY-MM-DD') AS d, rate::text AS rate FROM loc_exchange_rates
       WHERE company_id = $1 AND from_currency = $2 AND to_currency = $3 AND rate_date <= $4 ORDER BY rate_date DESC LIMIT 1`,
      [companyId, from, to, date],
    );
    const inverse = await this.pool.query(
      `SELECT to_char(rate_date, 'YYYY-MM-DD') AS d, rate::text AS rate FROM loc_exchange_rates
       WHERE company_id = $1 AND from_currency = $3 AND to_currency = $2 AND rate_date <= $4 ORDER BY rate_date DESC LIMIT 1`,
      [companyId, from, to, date],
    );
    const d = direct.rows[0];
    const i = inverse.rows[0];
    if (d && (!i || d.d >= i.d)) return { rate: new Decimal(d.rate), date: d.d, inverse: false };
    if (i) return { rate: new Decimal(1).div(new Decimal(i.rate)), date: i.d, inverse: true };
    return null;
  }

  async convert(companyId: string, amount: string, from: string, to: string, date: string) {
    const src = await this.currency(from);
    const dst = await this.currency(to);
    const a = new Decimal(amount);
    if (!a.isFinite()) throw new BadRequestException('amount must be a number');
    const found = await this.findRate(companyId, src.code, dst.code, date);
    if (!found) throw new NotFoundException(`No exchange rate ${from}->${to} on or before ${date}`);
    const result = a.mul(found.rate).toDecimalPlaces(dst.decimals, Decimal.ROUND_HALF_EVEN);
    return { amount: a.toFixed(), from, to, rate: found.rate.toSignificantDigits(15).toFixed(), rateDate: found.date, inverse: found.inverse, result: result.toFixed(dst.decimals) };
  }

  async setPreferences(userId: string, prefs: { locale?: string | null; timezone?: string | null }) {
    if (prefs.timezone) {
      try { new Intl.DateTimeFormat('en-US', { timeZone: prefs.timezone }); } catch { throw new BadRequestException('Unknown time zone'); }
    }
    const before = await this.getPreferences(userId);
    const next = { locale: prefs.locale === undefined ? before.locale : prefs.locale, timezone: prefs.timezone === undefined ? before.timezone : prefs.timezone };
    const r = await this.pool.query('UPDATE iam_users SET locale = $2, timezone = $3, updated_at = now() WHERE id = $1 AND deleted_at IS NULL', [userId, next.locale, next.timezone]);
    if (!r.rowCount) throw new NotFoundException('User not found');
    await this.audit.record({ entity: 'user_preferences', entityId: userId, action: 'update', before, after: next });
    return next;
  }

  async getPreferences(userId: string): Promise<{ locale: string | null; timezone: string | null }> {
    const r = await this.pool.query('SELECT locale, timezone FROM iam_users WHERE id = $1 AND deleted_at IS NULL', [userId]);
    if (!r.rowCount) throw new NotFoundException('User not found');
    return r.rows[0];
  }

  async companyCalendarSettings(companyId: string) {
    const r = await this.pool.query('SELECT fiscal_year_start_month, timezone, base_currency FROM org_companies WHERE id = $1 AND deleted_at IS NULL', [companyId]);
    if (!r.rowCount) throw new NotFoundException('Company not found');
    return { startMonth: r.rows[0].fiscal_year_start_month as number, timezone: r.rows[0].timezone as string, baseCurrency: r.rows[0].base_currency as string };
  }
}

