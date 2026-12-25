import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import type { Pool } from 'pg';
import { z } from 'zod';
import { loadConfig } from '../../config';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { isPublishable, matchesEvent } from '../integrations/events';
import { OutboundError, safeRequest } from '../integrations/net-guard';
import type { AuthUser } from '../iam/iam.service';
import { CustomFieldsService } from '../platform/custom-fields.service';
import { PlatformService } from '../platform/platform.service';
import { PluginsService } from '../plugins/plugins.service';
import { ApprovalsService } from '../workflow/approvals.service';
import { checkFields, fieldsSchema, validateSubmission, type FormField } from './forms';
import { actionSchema, checkCond, condSchema, evaluate, getPath, render, triggerSchema, type Action, type Cond } from './rules';

type Row = Record<string, unknown>;
export const formIn = z.object({ code: z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/), name: z.string().trim().min(1).max(120), description: z.string().max(500).optional(), fields: fieldsSchema });
export const formUpdate = z.object({ name: z.string().trim().min(1).max(120).optional(), description: z.string().max(500).nullable().optional(), fields: fieldsSchema.optional(), status: z.enum(['draft', 'published', 'archived']).optional() });
export const submitIn = z.object({ data: z.record(z.string(), z.unknown()) });
export const ruleIn = z.object({ name: z.string().trim().min(1).max(120), description: z.string().max(500).optional(), trigger: triggerSchema, conditions: condSchema.nullable().optional(), actions: z.array(actionSchema).min(1).max(10), active: z.boolean().optional() });
export const ruleUpdate = ruleIn.partial();
export const simulateIn = z.object({ event: z.object({ entity: z.string().min(1), entityId: z.string().nullable().optional(), action: z.string().min(1), actor: z.string().optional(), before: z.unknown().optional(), after: z.unknown().optional() }) });
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
export const MAX_RUNS_PER_HOUR = 200;
const EXCLUDED = /^(rule|br_|form_def|automation)/;

@Injectable()
export class NoCodeService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout; private busy = false;
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly cf: CustomFieldsService, private readonly approvals: ApprovalsService, private readonly platform: PlatformService, private readonly plugins: PluginsService) {}
  onModuleInit() { if (loadConfig().NODE_ENV === 'test') return; this.timer = setInterval(() => { if (this.busy) return; this.busy = true; this.runPending().catch(() => undefined).finally(() => { this.busy = false; }); }, 5000); this.timer.unref(); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  private q(sql: string, p: unknown[] = []) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }
  private dup(e: unknown, msg: string): never { if ((e as { code?: string }).code === '23505') throw new ConflictException(msg); throw e; }

  // ---- forms ------------------------------------------------------------------------------------------------------------------
  private formPub(r: Row) { return { id: r.id, code: r.code, name: r.name, description: r.description, fields: r.fields, status: r.status, version: r.version, submissions: r.submissions, updatedAt: r.updated_at }; }
  async forms(companyId: string, publishedOnly: boolean) { return (await this.q(`SELECT f.*, (SELECT count(*)::int FROM fb_submissions s WHERE s.form_id = f.id) AS submissions FROM fb_forms f WHERE company_id = $1 ${publishedOnly ? `AND status = 'published'` : ''} ORDER BY name`, [companyId])).map((r) => this.formPub(r)); }
  private async form(companyId: string, key: string) { const r = (await this.q(`SELECT *, 0 AS submissions FROM fb_forms WHERE company_id = $1 AND (code = $2 OR id::text = $2)`, [companyId, key]))[0]; if (!r) throw new NotFoundException('Form not found'); return r; }
  async getForm(companyId: string, key: string) { return this.formPub(await this.form(companyId, key)); }
  async createForm(companyId: string, user: AuthUser, i: z.infer<typeof formIn>) {
    const e = checkFields(i.fields); if (e) throw new BadRequestException(e); const id = uuidv7();
    try { await this.q('INSERT INTO fb_forms (id, company_id, code, name, description, fields, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, i.code, i.name, i.description ?? null, JSON.stringify(i.fields), user.id]); } catch (x) { this.dup(x, 'A form with that code already exists'); }
    await this.audit.record({ entity: 'form_def', entityId: id, action: 'create', after: { code: i.code, name: i.name, fields: i.fields.length }, companyId, actor: who(user) }); return this.getForm(companyId, id);
  }
  async updateForm(companyId: string, user: AuthUser, key: string, i: z.infer<typeof formUpdate>) {
    const cur = await this.form(companyId, key); if (i.fields) { const e = checkFields(i.fields); if (e) throw new BadRequestException(e); }
    const bump = i.fields ? 1 : 0;
    await this.q('UPDATE fb_forms SET name = $2, description = $3, fields = $4, status = $5, version = version + $6, updated_at = now() WHERE id = $1', [cur.id, i.name ?? cur.name, i.description === undefined ? cur.description : i.description, JSON.stringify(i.fields ?? cur.fields), i.status ?? cur.status, bump]);
    await this.audit.record({ entity: 'form_def', entityId: cur.id as string, action: 'update', after: { status: i.status, fieldsChanged: !!i.fields }, companyId, actor: who(user) }); return this.getForm(companyId, cur.id as string);
  }
  async submit(companyId: string, user: AuthUser, key: string, data: Record<string, unknown>) {
    const f = await this.form(companyId, key); if (f.status !== 'published') throw new ConflictException('The form is not published');
    const r = validateSubmission(f.fields as FormField[], data); if (!r.ok) throw new UnprocessableEntityException({ message: r.errors.join('; '), errors: r.errors }); const id = uuidv7();
    await this.q('INSERT INTO fb_submissions (id, company_id, form_id, form_version, data, submitted_by) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, f.id, f.version, JSON.stringify(r.value), user.id]);
    await this.audit.record({ entity: 'form_submission', entityId: id, action: 'create', after: { form: f.code, formVersion: f.version, ...r.value }, companyId, actor: who(user) }); return { id, formVersion: f.version, data: r.value };
  }
  async submissions(companyId: string, key: string) { const f = await this.form(companyId, key); return this.q(`SELECT s.id, s.form_version, s.data, u.email AS submitted_by, s.created_at FROM fb_submissions s LEFT JOIN iam_users u ON u.id = s.submitted_by WHERE s.form_id = $1 AND s.company_id = $2 ORDER BY s.created_at DESC, s.id DESC LIMIT 200`, [f.id, companyId]); }

  // ---- rules ------------------------------------------------------------------------------------------------------------------
  private rulePub(r: Row) { return { id: r.id, name: r.name, description: r.description, trigger: r.trigger, conditions: r.conditions, actions: r.actions, active: r.active, pausedReason: r.paused_reason, runs: r.runs, failures: r.failures, lastRunAt: r.last_run_at }; }
  async rules(companyId: string) { return (await this.q(`SELECT r.*, (SELECT count(*)::int FROM br_runs x WHERE x.rule_id = r.id) AS runs, (SELECT count(*)::int FROM br_runs x WHERE x.rule_id = r.id AND x.status = 'failed') AS failures, (SELECT max(created_at) FROM br_runs x WHERE x.rule_id = r.id) AS last_run_at FROM br_rules r WHERE company_id = $1 ORDER BY name`, [companyId])).map((r) => this.rulePub(r)); }
  private async ruleRow(companyId: string, id: string) { const r = (await this.q('SELECT * FROM br_rules WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!r) throw new NotFoundException('Rule not found'); return r; }
  private async checkRule(companyId: string, trigger: string, conditions: Cond | null | undefined, actions: Action[]) {
    if (conditions) { const e = checkCond(conditions); if (e) throw new BadRequestException(e); }
    const ent = trigger.split('.')[0]!; if (ent !== '*' && !isPublishable(ent)) throw new BadRequestException(`"${ent}" events cannot trigger rules`); if (EXCLUDED.test(ent)) throw new BadRequestException(`"${ent}" events cannot trigger rules`);
    for (const a of actions) if (a.type === 'notify' && a.userId && !(await this.q('SELECT 1 FROM iam_users WHERE id = $1', [a.userId]))[0]) throw new BadRequestException('Unknown user in notify action');
  }
  async createRule(companyId: string, user: AuthUser, i: z.infer<typeof ruleIn>) {
    await this.checkRule(companyId, i.trigger, i.conditions, i.actions); const id = uuidv7();
    // Rules only see events that happen after they exist.
    await this.q(`INSERT INTO br_cursor (company_id, occurred_at, audit_id) SELECT $1, COALESCE((SELECT occurred_at FROM audit_log WHERE company_id = $1 ORDER BY occurred_at DESC, id DESC LIMIT 1), now()), COALESCE((SELECT id FROM audit_log WHERE company_id = $1 ORDER BY occurred_at DESC, id DESC LIMIT 1), '00000000-0000-0000-0000-000000000000') ON CONFLICT DO NOTHING`, [companyId]);
    try { await this.q('INSERT INTO br_rules (id, company_id, name, description, trigger, conditions, actions, active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, i.name, i.description ?? null, i.trigger, i.conditions ? JSON.stringify(i.conditions) : null, JSON.stringify(i.actions), i.active ?? true, user.id]); } catch (x) { this.dup(x, 'A rule with that name already exists'); }
    await this.audit.record({ entity: 'automation_rule', entityId: id, action: 'create', after: { name: i.name, trigger: i.trigger, actions: i.actions.map((a) => a.type) }, companyId, actor: who(user) }); return this.rulePub(await this.ruleRow(companyId, id));
  }
  async updateRule(companyId: string, user: AuthUser, id: string, i: z.infer<typeof ruleUpdate>) {
    const cur = await this.ruleRow(companyId, id); const trigger = i.trigger ?? (cur.trigger as string); const cond = i.conditions === undefined ? (cur.conditions as Cond | null) : i.conditions; const actions = i.actions ?? (cur.actions as Action[]); await this.checkRule(companyId, trigger, cond, actions);
    const active = i.active ?? (cur.active as boolean);
    try { await this.q('UPDATE br_rules SET name = $2, description = $3, trigger = $4, conditions = $5, actions = $6, active = $7, paused_reason = CASE WHEN $7 THEN NULL ELSE paused_reason END, updated_at = now() WHERE id = $1', [id, i.name ?? cur.name, i.description ?? cur.description, trigger, cond ? JSON.stringify(cond) : null, JSON.stringify(actions), active]); } catch (x) { this.dup(x, 'A rule with that name already exists'); }
    await this.audit.record({ entity: 'automation_rule', entityId: id, action: 'update', after: { active, trigger }, companyId, actor: who(user) }); return this.rulePub(await this.ruleRow(companyId, id));
  }
  async removeRule(companyId: string, user: AuthUser, id: string) { await this.ruleRow(companyId, id); await this.q('DELETE FROM br_rules WHERE id = $1', [id]); await this.audit.record({ entity: 'automation_rule', entityId: id, action: 'delete', after: {}, companyId, actor: who(user) }); return { deleted: true }; }
  runs(companyId: string, id: string) { return this.q('SELECT id, audit_id, event_type, status, detail, created_at FROM br_runs WHERE rule_id = $1 AND company_id = $2 ORDER BY created_at DESC, id DESC LIMIT 100', [id, companyId]); }
  /** Dry run: says whether a sample event would match and what each action would do, without doing anything. */
  async simulate(companyId: string, id: string, ev: z.infer<typeof simulateIn>['event']) {
    const r = await this.ruleRow(companyId, id); const ctx = { entity: ev.entity, entityId: ev.entityId ?? null, action: ev.action, actor: ev.actor ?? '', companyId, before: ev.before ?? null, after: ev.after ?? null };
    const type = `${ev.entity}.${ev.action}`; const triggered = matchesEvent([r.trigger as string], type); const matched = triggered && evaluate(r.conditions as Cond | null, ctx);
    return { triggered, matched, actions: matched ? (r.actions as Action[]).map((a) => this.describe(a, ctx)) : [] };
  }
  private describe(a: Action, ctx: unknown) { return a.type === 'notify' ? { ...a, title: render(a.title, ctx), body: a.body ? render(a.body, ctx) : undefined } : a.type === 'http' || a.type === 'plugin' ? a : a.type === 'start_approval' ? { ...a, summary: a.summary ? render(a.summary, ctx) : undefined } : a; }

  // ---- engine -----------------------------------------------------------------------------------------------------------------
  /** Reads new audit events per company in order and runs the matching active rules. Returns how many rule executions happened. */
  async runPending(batch = 200): Promise<number> {
    const lock = await this.pool.connect(); let executed = 0;
    try {
      if (!(await lock.query('SELECT pg_try_advisory_lock(727001) AS ok')).rows[0].ok) return 0;
      for (const cur of (await lock.query(`SELECT c.company_id, c.occurred_at::text AS at, c.audit_id FROM br_cursor c WHERE EXISTS (SELECT 1 FROM br_rules r WHERE r.company_id = c.company_id AND r.active)`)).rows as Row[]) {
        const companyId = cur.company_id as string; const events = await this.q(`SELECT id, occurred_at::text AS at, actor_user_id, actor_email, entity, entity_id, action, before, after FROM audit_log WHERE company_id = $1 AND (occurred_at, id) > ($2::timestamptz, $3::uuid) ORDER BY occurred_at, id LIMIT $4`, [companyId, cur.at, cur.audit_id, batch]);
        if (!events.length) continue; const rules = (await this.q('SELECT * FROM br_rules WHERE company_id = $1 AND active', [companyId]));
        for (const e of events) { if (isPublishable(e.entity as string) && !EXCLUDED.test(e.entity as string)) executed += await this.fire(companyId, rules, e); }
        const last = events[events.length - 1]!; await this.q('UPDATE br_cursor SET occurred_at = $2::timestamptz, audit_id = $3 WHERE company_id = $1', [companyId, last.at, last.id]);
      }
      return executed;
    } finally { await lock.query('SELECT pg_advisory_unlock(727001)').catch(() => undefined); lock.release(); }
  }
  private async fire(companyId: string, rules: Row[], e: Row): Promise<number> {
    const type = `${e.entity as string}.${e.action as string}`; const ctx = { entity: e.entity, entityId: e.entity_id, action: e.action, actor: e.actor_email ?? '', companyId, before: e.before, after: e.after }; let n = 0;
    for (const r of rules) {
      if (!matchesEvent([r.trigger as string], type) || !evaluate(r.conditions as Cond | null, ctx)) continue;
      const recent = (await this.q(`SELECT count(*)::int AS n FROM br_runs WHERE rule_id = $1 AND created_at > now() - interval '1 hour'`, [r.id]))[0]!.n as number;
      if (recent >= MAX_RUNS_PER_HOUR) { await this.q(`UPDATE br_rules SET active = false, paused_reason = $2 WHERE id = $1`, [r.id, `Paused automatically: more than ${MAX_RUNS_PER_HOUR} runs in one hour (possible loop)`]); continue; }
      const detail: Row[] = []; let ok = true;
      for (const a of r.actions as Action[]) { try { detail.push({ action: a.type, ...(await this.perform(companyId, a, ctx, e)) }); } catch (x) { ok = false; detail.push({ action: a.type, error: ((x as Error).message ?? 'failed').slice(0, 300) }); break; } }
      await this.q('INSERT INTO br_runs (id, company_id, rule_id, audit_id, event_type, status, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)', [uuidv7(), companyId, r.id, e.id, type, ok ? 'ok' : 'failed', JSON.stringify(detail)]); n++;
    }
    return n;
  }
  private async perform(companyId: string, a: Action, ctx: { entity: unknown; entityId: unknown; actor: unknown; before: unknown; after: unknown }, e: Row): Promise<Row> {
    const entityId = ctx.entityId as string | null;
    switch (a.type) {
      case 'notify': {
        const userId = a.userId ?? (e.actor_user_id as string | null); if (!userId) throw new Error('The event has no user to notify');
        await this.platform.notify({ userId, companyId, type: 'rule.notify', title: render(a.title, ctx), ...(a.body ? { body: render(a.body, ctx) } : {}) }); return { userId };
      }
      case 'start_approval': {
        if (!entityId || !/^[0-9a-f-]{36}$/.test(entityId)) throw new Error('The event has no record id to approve'); if (!e.actor_user_id) throw new Error('The event has no requesting user');
        const amount = a.amountField ? getPath(ctx, a.amountField) : undefined; const user: AuthUser = { id: e.actor_user_id as string, email: String(e.actor_email ?? ''), fullName: '', permissions: new Set<string>(), companyAccess: [companyId], twoFactorEnabled: false };
        const req = await this.approvals.submit(companyId, user, { entityType: ctx.entity as string, entityId, ...(amount !== undefined && amount !== null && !Number.isNaN(Number(amount)) ? { amount: String(amount) } : {}), ...(a.summary ? { summary: render(a.summary, ctx) } : {}) }); return { requestId: (req as { id: string }).id };
      }
      case 'set_custom_field': {
        if (!entityId) throw new Error('The event has no record id'); await this.cf.set(companyId, ctx.entity as string, entityId, { [a.key]: a.value }); return { key: a.key };
      }
      case 'plugin': { const r = await this.plugins.invoke(companyId, a.key, { ...ctx, companyId }, 'rule'); if (!r.ok) throw new Error(r.error ?? 'Plugin failed'); return { key: a.key, durationMs: r.durationMs }; }
      case 'http': {
        try { const res = await safeRequest(a.url, { method: 'POST', allowPrivate: loadConfig().OUTBOUND_ALLOW_PRIVATE === 'true', timeoutMs: 10_000, maxBytes: 2048, headers: { 'Content-Type': 'application/json', 'User-Agent': 'xERP-Rules/1' }, body: JSON.stringify({ rule: true, ...ctx, companyId }) }); if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`); return { status: res.status }; }
        catch (x) { throw x instanceof OutboundError ? new Error(x.message) : x; }
      }
    }
  }
}
