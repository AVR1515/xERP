import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { periodFor, renderNumber, validateFormat, type Reset } from './numbering';

export interface SeriesInput { docType: string; format: string; reset?: Reset; startAt?: number; gapless?: boolean }
const COLS = 'id, doc_type, format, reset, start_at, gapless, version';
const isoDate = (d?: string) => d ?? new Date().toISOString().slice(0, 10);

@Injectable()
export class NumberingService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  list(companyId: string) {
    return this.pool.query(`SELECT ${COLS} FROM num_series WHERE company_id = $1 ORDER BY doc_type`, [companyId]).then((r) => r.rows);
  }

  async create(companyId: string, input: SeriesInput) {
    const reset = input.reset ?? 'never';
    const bad = validateFormat(input.format, reset);
    if (bad) throw new BadRequestException(bad);
    const id = uuidv7();
    try {
      await this.pool.query('INSERT INTO num_series (id, company_id, doc_type, format, reset, start_at, gapless) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [id, companyId, input.docType, input.format, reset, input.startAt ?? 1, input.gapless ?? false]);
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('A series for this document type already exists');
      throw e;
    }
    const row = { id, doc_type: input.docType, format: input.format, reset, start_at: input.startAt ?? 1, gapless: input.gapless ?? false, version: 1 };
    await this.audit.record({ entity: 'number_series', entityId: id, action: 'create', after: row, companyId });
    return row;
  }

  /** Format can always change (old numbers stay as issued); behaviour that affects uniqueness only before first use. */
  async update(companyId: string, id: string, input: Partial<SeriesInput> & { version: number }) {
    const cur = (await this.pool.query(`SELECT ${COLS} FROM num_series WHERE id = $1 AND company_id = $2`, [id, companyId])).rows[0];
    if (!cur) throw new NotFoundException('Series not found');
    const used = (await this.pool.query('SELECT 1 FROM num_counters WHERE series_id = $1 LIMIT 1', [id])).rowCount! > 0;
    const next = { format: input.format ?? cur.format, reset: input.reset ?? cur.reset, start_at: input.startAt ?? cur.start_at, gapless: input.gapless ?? cur.gapless };
    if (used && (next.reset !== cur.reset || next.start_at !== cur.start_at)) throw new ConflictException('Reset policy and start value cannot change once numbers have been issued');
    const bad = validateFormat(next.format, next.reset);
    if (bad) throw new BadRequestException(bad);
    const r = await this.pool.query(
      `UPDATE num_series SET format = $4, reset = $5, start_at = $6, gapless = $7, version = version + 1, updated_at = now()
        WHERE id = $1 AND company_id = $2 AND version = $3 RETURNING ${COLS}`,
      [id, companyId, input.version, next.format, next.reset, next.start_at, next.gapless]);
    if (!r.rows[0]) throw new ConflictException('The series was modified by someone else; reload and retry');
    await this.audit.record({ entity: 'number_series', entityId: id, action: 'update', before: cur, after: r.rows[0], companyId });
    return r.rows[0];
  }

  /** The number the next allocation would produce (does not consume it). */
  async preview(companyId: string, docType: string, date?: string) {
    const d = isoDate(date);
    const s = await this.series(this.pool, companyId, docType);
    const last = (await this.pool.query('SELECT last_value FROM num_counters WHERE series_id = $1 AND period = $2', [s.id, periodFor(s.reset, d)])).rows[0]?.last_value;
    return { number: renderNumber(s.format, last === undefined ? s.start_at : last + 1, d) };
  }

  private async series(db: Pick<Pool, 'query'>, companyId: string, docType: string) {
    const s = (await db.query(`SELECT ${COLS} FROM num_series WHERE company_id = $1 AND doc_type = $2`, [companyId, docType])).rows[0];
    if (!s) throw new NotFoundException(`No numbering series configured for "${docType}"`);
    return s as { id: string; format: string; reset: Reset; start_at: number; gapless: boolean };
  }

  /**
   * Issues the next number for a document of `date` (`YYYY-MM-DD`).
   * Gapless series must pass the caller's transaction `client`: the counter row stays locked until it commits,
   * so a rollback gives the number back and concurrent issuers are serialised in order.
   * Other series use their own atomic statement: unique and increasing, but a rolled-back document leaves a gap.
   */
  async allocate(companyId: string, docType: string, date?: string, client?: PoolClient): Promise<string> {
    const d = isoDate(date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new BadRequestException('Invalid document date');
    const s = await this.series(client ?? this.pool, companyId, docType);
    // Gapless without a caller transaction commits on its own, which is trivially gapless.
    const exec = s.gapless && client ? client : this.pool;
    const r = await exec.query(
      `INSERT INTO num_counters (series_id, period, last_value) VALUES ($1, $2, $3)
       ON CONFLICT (series_id, period) DO UPDATE SET last_value = num_counters.last_value + 1 RETURNING last_value`,
      [s.id, periodFor(s.reset, d), s.start_at]);
    return renderNumber(s.format, r.rows[0].last_value, d);
  }
}
