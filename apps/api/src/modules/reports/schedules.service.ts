import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, type OnModuleDestroy, type OnModuleInit, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { loadConfig } from '../../config';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { IamService, type AuthUser } from '../iam/iam.service';
import { PlatformService } from '../platform/platform.service';
import { datasetById } from './datasets';
import { definitionSchema } from './report-rules';
import { ReportsService } from './reports.service';
import { nextRun, type ScheduleInput } from './schedule-rules';

const COLS = 's.id, s.report_id, s.name, s.frequency, s.weekday, s.month_day, s.hour_utc, s.format, s.recipients, s.to_inbox, s.enabled, s.next_run_at, s.last_run_at, s.last_status, s.last_error, s.created_by, s.version';
const RETENTION_DAYS = 90;

/** Runs saved reports on a schedule, as the schedule's owner (with the owner's *current* permissions), and delivers them to the in-app inbox and/or e-mail. */
@Injectable()
export class SchedulesService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly reports: ReportsService, private readonly iam: IamService, private readonly platform: PlatformService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }

  onModuleInit() {
    if (loadConfig().NODE_ENV !== 'test') { this.timer = setInterval(() => void this.runDue().catch(() => undefined), 60_000); this.timer.unref(); }
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async list(companyId: string, user: AuthUser) {
    const all = user.permissions.has('rpt.schedules.admin');
    return this.q(`SELECT ${COLS}, (SELECT name FROM rpt_reports r WHERE r.id = s.report_id) AS report_name FROM rpt_schedules s WHERE s.company_id = $1 AND s.deleted_at IS NULL AND ($3 OR s.created_by = $2) ORDER BY lower(s.name)`, [companyId, user.id, all]);
  }
  private async mine(companyId: string, user: AuthUser, id: string) {
    const r = (await this.q(`SELECT ${COLS} FROM rpt_schedules s WHERE s.id = $1 AND s.company_id = $2 AND s.deleted_at IS NULL`, [id, companyId]))[0];
    if (!r) throw new NotFoundException('Schedule not found');
    if (r.created_by !== user.id && !user.permissions.has('rpt.schedules.admin')) throw new ForbiddenException('Only the owner can change this schedule');
    return r;
  }
  private async checkReport(companyId: string, user: AuthUser, reportId: string) {
    const rep = await this.reports.get(companyId, user, reportId); // 404 if not visible
    const ds = datasetById(rep.dataset);
    if (!ds || !user.permissions.has(ds.permission)) throw new ForbiddenException('You cannot read the data of this report');
    return rep;
  }
  async create(companyId: string, user: AuthUser, i: ScheduleInput) {
    await this.checkReport(companyId, user, i.reportId);
    const id = uuidv7();
    const next = nextRun({ frequency: i.frequency, weekday: i.weekday, monthDay: i.monthDay, hourUtc: i.hourUtc }, new Date());
    await this.pool.query(`INSERT INTO rpt_schedules (id, company_id, report_id, name, frequency, weekday, month_day, hour_utc, format, recipients, to_inbox, enabled, next_run_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [id, companyId, i.reportId, i.name, i.frequency, i.frequency === 'weekly' ? i.weekday : null, i.frequency === 'monthly' ? i.monthDay : null, i.hourUtc, i.format, JSON.stringify(i.recipients), i.toInbox, i.enabled, next, user.id]);
    await this.audit.record({ entity: 'report_schedule', entityId: id, action: 'create', after: { name: i.name, recipients: i.recipients, frequency: i.frequency }, companyId, actor: this.who(user) });
    return (await this.q(`SELECT ${COLS} FROM rpt_schedules s WHERE s.id = $1`, [id]))[0];
  }
  async update(companyId: string, user: AuthUser, id: string, i: ScheduleInput & { version: number }) {
    const cur = await this.mine(companyId, user, id);
    if (cur.version !== i.version) throw new ConflictException('The schedule was changed by someone else; reload and retry');
    if (i.reportId !== cur.report_id) await this.checkReport(companyId, user, i.reportId);
    const next = nextRun({ frequency: i.frequency, weekday: i.weekday, monthDay: i.monthDay, hourUtc: i.hourUtc }, new Date());
    await this.pool.query(`UPDATE rpt_schedules SET report_id=$2, name=$3, frequency=$4, weekday=$5, month_day=$6, hour_utc=$7, format=$8, recipients=$9, to_inbox=$10, enabled=$11, next_run_at=$12, version=version+1, updated_at=now() WHERE id=$1`,
      [id, i.reportId, i.name, i.frequency, i.frequency === 'weekly' ? i.weekday : null, i.frequency === 'monthly' ? i.monthDay : null, i.hourUtc, i.format, JSON.stringify(i.recipients), i.toInbox, i.enabled, next]);
    await this.audit.record({ entity: 'report_schedule', entityId: id, action: 'update', after: { name: i.name, recipients: i.recipients, enabled: i.enabled }, companyId, actor: this.who(user) });
    return (await this.q(`SELECT ${COLS} FROM rpt_schedules s WHERE s.id = $1`, [id]))[0];
  }
  async remove(companyId: string, user: AuthUser, id: string) {
    await this.mine(companyId, user, id);
    await this.pool.query('UPDATE rpt_schedules SET deleted_at = now(), enabled = false WHERE id = $1', [id]);
    await this.audit.record({ entity: 'report_schedule', entityId: id, action: 'delete', companyId, actor: this.who(user) });
    return { ok: true };
  }
  async runNow(companyId: string, user: AuthUser, id: string) {
    await this.mine(companyId, user, id);
    const r = await this.execute(id, new Date(), false);
    if (r.status !== 'ok') throw new BadRequestException(r.error ?? 'The report could not be generated');
    return r;
  }

  /** Runs every due schedule once (a failure disables nothing; it is recorded and the schedule moves on to its next slot). */
  async runDue(now = new Date()): Promise<{ ran: number; failed: number }> {
    let ran = 0, failed = 0;
    for (;;) {
      const claimed = await this.pool.query(`UPDATE rpt_schedules SET next_run_at = next_run_at WHERE id = (SELECT id FROM rpt_schedules WHERE enabled AND deleted_at IS NULL AND next_run_at <= $1 ORDER BY next_run_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id`, [now]);
      if (!claimed.rowCount) break;
      const r = await this.execute(claimed.rows[0].id, now, true);
      if (r.status === 'ok') ran++; else failed++;
    }
    await this.pool.query(`DELETE FROM rpt_inbox WHERE generated_at < $1::timestamptz - ($2 || ' days')::interval`, [now, String(RETENTION_DAYS)]);
    return { ran, failed };
  }

  private async execute(id: string, now: Date, advance: boolean): Promise<{ status: 'ok' | 'error'; error?: string; rows?: number }> {
    const s = (await this.q(`SELECT ${COLS}, s.company_id FROM rpt_schedules s WHERE s.id = $1`, [id]))[0];
    let status: 'ok' | 'error' = 'ok'; let error: string | undefined; let rows: number | undefined;
    try {
      const owner = await this.iam.loadAuthUser(s.created_by, s.company_id);
      if (!owner) throw new Error('The schedule owner is no longer active');
      const rep = await this.checkReport(s.company_id, owner, s.report_id);
      const f = await this.reports.export(s.company_id, owner, definitionSchema.parse(rep.definition), s.format, rep.name);
      rows = f.rowCount;
      const generated = `${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
      if (s.to_inbox) await this.pool.query(`INSERT INTO rpt_inbox (id, company_id, user_id, schedule_id, title, format, filename, content_type, size_bytes, row_count, truncated, content, generated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [uuidv7(), s.company_id, s.created_by, id, rep.name, s.format, f.filename, f.type, f.body.length, f.rowCount, f.truncated, f.body, now]);
      for (const to of s.recipients as string[]) await this.platform.queueEmail(to, `Report: ${rep.name}`, `Attached is the scheduled report "${rep.name}" (${f.rowCount} rows${f.truncated ? ', truncated' : ''}), generated ${generated}.`, { filename: f.filename, contentType: f.type, content: f.body });
    } catch (e) { status = 'error'; error = String((e as Error).message ?? e).slice(0, 500); }
    const next = advance ? nextRun({ frequency: s.frequency, weekday: s.weekday, monthDay: s.month_day, hourUtc: s.hour_utc }, now) : null;
    await this.pool.query(`UPDATE rpt_schedules SET last_run_at = $2, last_status = $3, last_error = $4, next_run_at = COALESCE($5, next_run_at) WHERE id = $1`, [id, now, status, error ?? null, next]);
    return { status, error, rows };
  }

  // ---- inbox ----------------------------------------------------------------------
  inbox(companyId: string, user: AuthUser) {
    return this.q(`SELECT id, schedule_id, title, format, filename, size_bytes, row_count, truncated, generated_at, read_at FROM rpt_inbox WHERE company_id = $1 AND user_id = $2 ORDER BY generated_at DESC LIMIT 200`, [companyId, user.id]);
  }
  async download(companyId: string, user: AuthUser, id: string) {
    const r = (await this.q('SELECT filename, content_type, content FROM rpt_inbox WHERE id = $1 AND company_id = $2 AND user_id = $3', [id, companyId, user.id]))[0];
    if (!r) throw new NotFoundException('Report not found');
    await this.pool.query('UPDATE rpt_inbox SET read_at = COALESCE(read_at, now()) WHERE id = $1', [id]);
    return { filename: r.filename as string, type: r.content_type as string, body: r.content as Buffer };
  }
  async removeInbox(companyId: string, user: AuthUser, id: string) {
    const r = await this.pool.query('DELETE FROM rpt_inbox WHERE id = $1 AND company_id = $2 AND user_id = $3', [id, companyId, user.id]);
    if (!r.rowCount) throw new NotFoundException('Report not found');
    return { ok: true };
  }
}
