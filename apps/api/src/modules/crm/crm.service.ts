import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { PartiesService } from '../masterdata/parties.service';
import { NumberingService } from '../platform/numbering.service';
import { campaignRoi, DEFAULT_STAGES, isOverdue, leadGrade, leadScore, pipeline, winRate } from './crm-rules';

type Row = Record<string, unknown>;
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);
const FMT: Record<string, string> = { CRM_LEAD: 'LD-{N:5}', CRM_OPP: 'OP-{N:5}' };

@Injectable()
export class CrmService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly parties: PartiesService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }
  private async number(companyId: string, docType: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, docType, today(), c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType, format: FMT[docType]!, reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, docType, today(), c);
    }
  }
  private async owner(id: string | null | undefined) { if (id && !(await this.q('SELECT 1 FROM iam_users WHERE id = $1', [id]))[0]) throw new BadRequestException('Unknown owner'); }
  private async campaign(companyId: string, id: string | null | undefined) { if (id && !(await this.q('SELECT 1 FROM crm_campaigns WHERE id = $1 AND company_id = $2', [id, companyId]))[0]) throw new BadRequestException('Unknown campaign'); }

  // ---- pipeline stages ---------------------------------------------------------------------------------------------
  async stages(companyId: string): Promise<Row[]> {
    const have = await this.q('SELECT id, code, name, position, probability::text AS probability, kind FROM crm_stages WHERE company_id = $1 ORDER BY position', [companyId]);
    if (have.length) return have;
    for (const [i, s] of DEFAULT_STAGES.entries()) await this.q('INSERT INTO crm_stages (id, company_id, code, name, position, probability, kind) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (company_id, code) DO NOTHING', [uuidv7(), companyId, s.code, s.name, (i + 1) * 10, s.probability, s.kind]);
    return this.stages(companyId);
  }
  async updateStage(companyId: string, user: AuthUser, id: string, i: { name?: string; probability?: number }) {
    const s = (await this.stages(companyId)).find((x) => x.id === id); if (!s) throw new NotFoundException('Stage not found');
    if (i.probability !== undefined && s.kind !== 'open') throw new BadRequestException('Closed stages have a fixed probability');
    await this.q('UPDATE crm_stages SET name = COALESCE($2, name), probability = COALESCE($3, probability) WHERE id = $1', [id, i.name ?? null, i.probability ?? null]);
    await this.audit.record({ entity: 'crm_stage', entityId: id, action: 'update', after: i, companyId, actor: who(user) });
    return this.stages(companyId);
  }

  // ---- campaigns -------------------------------------------------------------------------------------------------------
  async campaigns(companyId: string): Promise<Row[]> {
    const rows = await this.q(`SELECT c.id, c.code, c.name, c.channel, c.status, c.budget::text AS budget, c.starts_on::text AS starts_on, c.ends_on::text AS ends_on,
        (SELECT count(*)::int FROM crm_leads l WHERE l.campaign_id = c.id) AS leads,
        (SELECT count(*)::int FROM crm_opportunities o WHERE o.campaign_id = c.id) AS opportunities,
        (SELECT count(*)::int FROM crm_opportunities o WHERE o.campaign_id = c.id AND o.status = 'won') AS won,
        (SELECT COALESCE(sum(o.amount), 0)::text FROM crm_opportunities o WHERE o.campaign_id = c.id AND o.status = 'won') AS won_amount
      FROM crm_campaigns c WHERE c.company_id = $1 ORDER BY c.code`, [companyId]);
    return rows.map((r) => ({ ...r, roi: campaignRoi(r.won_amount as string, r.budget as string), costPerLead: (r.leads as number) > 0 && !new Decimal(r.budget as string).isZero() ? new Decimal(r.budget as string).div(r.leads as number).toFixed(2) : null }));
  }
  async addCampaign(companyId: string, user: AuthUser, i: { code: string; name: string; channel?: string; budget?: string; startsOn?: string | null; endsOn?: string | null; status?: string }) {
    if (i.startsOn && i.endsOn && i.endsOn < i.startsOn) throw new BadRequestException('endsOn is before startsOn');
    const id = uuidv7();
    try { await this.q('INSERT INTO crm_campaigns (id, company_id, code, name, channel, budget, starts_on, ends_on, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, i.code, i.name, i.channel ?? 'email', i.budget ?? '0', i.startsOn ?? null, i.endsOn ?? null, i.status ?? 'planned']); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('Campaign code already exists'); throw e; }
    await this.audit.record({ entity: 'crm_campaign', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return (await this.campaigns(companyId)).find((c) => c.id === id)!;
  }

  // ---- leads ---------------------------------------------------------------------------------------------------------------
  async leads(companyId: string, f: { status?: string; ownerId?: string }): Promise<Row[]> {
    const rows = await this.q(`SELECT l.id, l.number, l.name, l.company_name, l.email, l.phone, l.source, l.status, l.score, l.owner_id, l.campaign_id, c.code AS campaign_code, l.party_id, l.opportunity_id, l.created_at
      FROM crm_leads l LEFT JOIN crm_campaigns c ON c.id = l.campaign_id WHERE l.company_id = $1 AND ($2::text IS NULL OR l.status = $2) AND ($3::uuid IS NULL OR l.owner_id = $3) ORDER BY l.score DESC, l.created_at DESC LIMIT 500`, [companyId, f.status ?? null, f.ownerId ?? null]);
    return rows.map((r) => ({ ...r, grade: leadGrade(r.score as number) }));
  }
  async createLead(companyId: string, user: AuthUser, i: { name: string; companyName?: string | null; email?: string | null; phone?: string | null; source?: string; campaignId?: string | null; ownerId?: string | null; notes?: string | null }) {
    await this.campaign(companyId, i.campaignId); await this.owner(i.ownerId);
    const source = i.source ?? (i.campaignId ? 'campaign' : 'other');
    if (i.email && (await this.q(`SELECT 1 FROM crm_leads WHERE company_id = $1 AND lower(email) = lower($2) AND status NOT IN ('disqualified', 'converted')`, [companyId, i.email]))[0]) throw new ConflictException('An open lead with this email already exists');
    const id = uuidv7(); const score = leadScore({ source, email: i.email, phone: i.phone, companyName: i.companyName });
    await this.tx(async (c) => {
      const no = await this.number(companyId, 'CRM_LEAD', c);
      await this.q('INSERT INTO crm_leads (id, company_id, number, name, company_name, email, phone, source, campaign_id, owner_id, score, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [id, companyId, no, i.name, i.companyName ?? null, i.email ?? null, i.phone ?? null, source, i.campaignId ?? null, i.ownerId ?? user.id, score, i.notes ?? null, user.id], c);
      await this.audit.record({ entity: 'crm_lead', entityId: id, action: 'create', after: { number: no, source, score }, companyId, actor: who(user) }, c);
    });
    return (await this.leads(companyId, {})).find((l) => l.id === id)!;
  }
  async setLeadStatus(companyId: string, user: AuthUser, id: string, i: { status: 'working' | 'qualified' | 'disqualified'; reason?: string }) {
    const l = (await this.q('SELECT status FROM crm_leads WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!l) throw new NotFoundException('Lead not found');
    if (l.status === 'converted') throw new ConflictException('The lead is already converted');
    if (i.status === 'disqualified' && !i.reason) throw new BadRequestException('Give a reason to disqualify a lead');
    await this.q('UPDATE crm_leads SET status = $2, disqualify_reason = $3 WHERE id = $1', [id, i.status, i.status === 'disqualified' ? i.reason : null]);
    await this.audit.record({ entity: 'crm_lead', entityId: id, action: i.status, after: i, companyId, actor: who(user) });
    return (await this.leads(companyId, {})).find((x) => x.id === id)!;
  }
  /** Converts a qualified lead: links (or creates) the customer and opens an opportunity in the first stage. */
  async convert(companyId: string, user: AuthUser, id: string, i: { opportunityName: string; amount: string; expectedClose?: string | null; partyId?: string | null; forceNew?: boolean }) {
    const l = (await this.q('SELECT * FROM crm_leads WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!l) throw new NotFoundException('Lead not found');
    if (l.status === 'converted') throw new ConflictException('The lead is already converted');
    if (l.status !== 'qualified') throw new ConflictException('Qualify the lead before converting it');
    let partyId = i.partyId ?? null;
    if (partyId) { if (!(await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND is_customer', [partyId, companyId]))[0]) throw new BadRequestException('Unknown customer'); }
    else {
      if (l.email && !i.forceNew) { const dup = (await this.q('SELECT id, legal_name FROM md_parties WHERE company_id = $1 AND lower(email) = lower($2) AND deleted_at IS NULL LIMIT 1', [companyId, l.email]))[0]; if (dup) throw new ConflictException(`A party with this email already exists (${dup.legal_name as string}); pass its id as partyId or set forceNew`); }
      const code = `CRM-${(l.number as string).replace(/\D/g, '')}`;
      partyId = ((await this.parties.create(companyId, { code, personType: l.company_name ? 'company' : 'individual', legalName: (l.company_name ?? l.name) as string, isCustomer: true, email: l.email as string | null, phone: l.phone as string | null })) as { id: string }).id;
    }
    const stages = await this.stages(companyId); const first = stages.find((s) => s.kind === 'open')!;
    const oid = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, 'CRM_OPP', c);
      await this.q('INSERT INTO crm_opportunities (id, company_id, number, name, party_id, lead_id, campaign_id, owner_id, stage_id, amount, expected_close, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [oid, companyId, no, i.opportunityName, partyId, id, l.campaign_id, l.owner_id, first.id, i.amount, i.expectedClose ?? null, user.id], c);
      await this.q('INSERT INTO crm_stage_history (opportunity_id, company_id, to_stage_id, amount, changed_by) VALUES ($1,$2,$3,$4,$5)', [oid, companyId, first.id, i.amount, user.id], c);
      await this.q(`UPDATE crm_leads SET status = 'converted', party_id = $2, opportunity_id = $3 WHERE id = $1`, [id, partyId, oid], c);
      await this.audit.record({ entity: 'crm_lead', entityId: id, action: 'convert', after: { partyId, opportunityId: oid }, companyId, actor: who(user) }, c);
    });
    return this.opportunity(companyId, oid);
  }

  // ---- opportunities -----------------------------------------------------------------------------------------------------
  async opportunities(companyId: string, f: { status?: string; stageId?: string; ownerId?: string }) {
    return this.q(`SELECT o.id, o.number, o.name, o.status, o.amount::text AS amount, o.expected_close::text AS expected_close, o.stage_id, s.name AS stage, s.probability::text AS probability, p.legal_name AS customer, o.owner_id, o.campaign_id, o.lost_reason,
        (o.amount * s.probability / 100)::numeric(18,2)::text AS weighted
      FROM crm_opportunities o JOIN crm_stages s ON s.id = o.stage_id JOIN md_parties p ON p.id = o.party_id
      WHERE o.company_id = $1 AND ($2::text IS NULL OR o.status = $2) AND ($3::uuid IS NULL OR o.stage_id = $3) AND ($4::uuid IS NULL OR o.owner_id = $4) ORDER BY o.created_at DESC LIMIT 500`, [companyId, f.status ?? null, f.stageId ?? null, f.ownerId ?? null]);
  }
  async opportunity(companyId: string, id: string) {
    const o = (await this.q(`SELECT o.id, o.number, o.name, o.status, o.amount::text AS amount, o.expected_close::text AS expected_close, o.stage_id, s.name AS stage, s.probability::text AS probability, p.id AS party_id, p.legal_name AS customer, o.lost_reason, o.lead_id FROM crm_opportunities o JOIN crm_stages s ON s.id = o.stage_id JOIN md_parties p ON p.id = o.party_id WHERE o.id = $1 AND o.company_id = $2`, [id, companyId]))[0];
    if (!o) throw new NotFoundException('Opportunity not found');
    const history = await this.q('SELECT h.seq::text AS seq, f.name AS from_stage, t.name AS to_stage, h.amount::text AS amount, h.changed_at FROM crm_stage_history h LEFT JOIN crm_stages f ON f.id = h.from_stage_id JOIN crm_stages t ON t.id = h.to_stage_id WHERE h.opportunity_id = $1 ORDER BY h.seq', [id]);
    return { ...o, history, activities: await this.activities(companyId, { opportunityId: id }) };
  }
  async createOpportunity(companyId: string, user: AuthUser, i: { name: string; partyId: string; amount: string; expectedClose?: string | null; campaignId?: string | null; ownerId?: string | null; stageId?: string }) {
    if (!(await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND is_customer', [i.partyId, companyId]))[0]) throw new BadRequestException('Unknown customer');
    await this.campaign(companyId, i.campaignId); await this.owner(i.ownerId);
    const stages = await this.stages(companyId); const st = i.stageId ? stages.find((s) => s.id === i.stageId) : stages.find((s) => s.kind === 'open');
    if (!st || st.kind !== 'open') throw new BadRequestException('Choose an open pipeline stage');
    const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, 'CRM_OPP', c);
      await this.q('INSERT INTO crm_opportunities (id, company_id, number, name, party_id, campaign_id, owner_id, stage_id, amount, expected_close, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, companyId, no, i.name, i.partyId, i.campaignId ?? null, i.ownerId ?? user.id, st.id, i.amount, i.expectedClose ?? null, user.id], c);
      await this.q('INSERT INTO crm_stage_history (opportunity_id, company_id, to_stage_id, amount, changed_by) VALUES ($1,$2,$3,$4,$5)', [id, companyId, st.id, i.amount, user.id], c);
      await this.audit.record({ entity: 'crm_opportunity', entityId: id, action: 'create', after: { number: no, amount: i.amount }, companyId, actor: who(user) }, c);
    });
    return this.opportunity(companyId, id);
  }
  async updateOpportunity(companyId: string, user: AuthUser, id: string, i: { name?: string; amount?: string; expectedClose?: string | null; ownerId?: string | null }) {
    await this.owner(i.ownerId);
    const o = (await this.q('SELECT status FROM crm_opportunities WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!o) throw new NotFoundException('Opportunity not found');
    if (o.status !== 'open') throw new ConflictException('A closed opportunity cannot be edited');
    await this.q('UPDATE crm_opportunities SET name = COALESCE($2, name), amount = COALESCE($3, amount), expected_close = CASE WHEN $4 THEN $5::date ELSE expected_close END, owner_id = CASE WHEN $6 THEN $7::uuid ELSE owner_id END WHERE id = $1', [id, i.name ?? null, i.amount ?? null, 'expectedClose' in i, i.expectedClose ?? null, 'ownerId' in i, i.ownerId ?? null]);
    await this.audit.record({ entity: 'crm_opportunity', entityId: id, action: 'update', after: i, companyId, actor: who(user) });
    return this.opportunity(companyId, id);
  }
  /** Moves an opportunity along the pipeline; closing as won/lost fixes its status. History is append-only. */
  async moveStage(companyId: string, user: AuthUser, id: string, i: { stageId: string; lostReason?: string }) {
    await this.tx(async (c) => {
      const o = (await this.q('SELECT stage_id, status, amount::text AS amount FROM crm_opportunities WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId], c))[0]; if (!o) throw new NotFoundException('Opportunity not found');
      if (o.status !== 'open') throw new ConflictException('The opportunity is already closed');
      const to = (await this.stages(companyId)).find((s) => s.id === i.stageId); if (!to) throw new BadRequestException('Unknown stage');
      if (to.id === o.stage_id) throw new BadRequestException('Already in this stage');
      if (to.kind === 'lost' && !i.lostReason) throw new BadRequestException('Give a reason for losing the opportunity');
      await this.q(`UPDATE crm_opportunities SET stage_id = $2, status = $3, lost_reason = $4, closed_at = CASE WHEN $3 = 'open' THEN NULL ELSE now() END WHERE id = $1`, [id, to.id, to.kind === 'open' ? 'open' : to.kind, to.kind === 'lost' ? i.lostReason : null], c);
      await this.q('INSERT INTO crm_stage_history (opportunity_id, company_id, from_stage_id, to_stage_id, amount, changed_by) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, o.stage_id, to.id, o.amount, user.id], c);
      await this.audit.record({ entity: 'crm_opportunity', entityId: id, action: 'stage', after: { to: to.code, lostReason: i.lostReason }, companyId, actor: who(user) }, c);
    });
    return this.opportunity(companyId, id);
  }

  // ---- activities ------------------------------------------------------------------------------------------------------------
  async activities(companyId: string, f: { leadId?: string; opportunityId?: string; ownerId?: string; open?: boolean }): Promise<Row[]> {
    const rows = await this.q(`SELECT a.id, a.type, a.subject, a.notes, a.due_date::text AS due_date, a.done, a.done_at, a.lead_id, a.opportunity_id, a.owner_id FROM crm_activities a
      WHERE a.company_id = $1 AND ($2::uuid IS NULL OR a.lead_id = $2) AND ($3::uuid IS NULL OR a.opportunity_id = $3) AND ($4::uuid IS NULL OR a.owner_id = $4) AND ($5::boolean IS NOT TRUE OR NOT a.done)
      ORDER BY a.done, a.due_date NULLS LAST, a.created_at DESC LIMIT 500`, [companyId, f.leadId ?? null, f.opportunityId ?? null, f.ownerId ?? null, f.open ?? null]);
    return rows.map((r) => ({ ...r, overdue: isOverdue(r.due_date as string | null, r.done as boolean, today()) }));
  }
  async addActivity(companyId: string, user: AuthUser, i: { type: string; subject: string; notes?: string | null; dueDate?: string | null; leadId?: string | null; opportunityId?: string | null; ownerId?: string | null }) {
    await this.owner(i.ownerId);
    if (i.leadId && !(await this.q('SELECT 1 FROM crm_leads WHERE id = $1 AND company_id = $2', [i.leadId, companyId]))[0]) throw new BadRequestException('Unknown lead');
    if (i.opportunityId && !(await this.q('SELECT 1 FROM crm_opportunities WHERE id = $1 AND company_id = $2', [i.opportunityId, companyId]))[0]) throw new BadRequestException('Unknown opportunity');
    const id = uuidv7(); const note = i.type === 'note';
    await this.q('INSERT INTO crm_activities (id, company_id, type, subject, notes, due_date, done, done_at, lead_id, opportunity_id, owner_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [id, companyId, i.type, i.subject, i.notes ?? null, i.dueDate ?? null, note, note ? new Date() : null, i.leadId ?? null, i.opportunityId ?? null, i.ownerId ?? user.id, user.id]);
    await this.audit.record({ entity: 'crm_activity', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return (await this.activities(companyId, {})).find((a) => a.id === id)!;
  }
  async completeActivity(companyId: string, user: AuthUser, id: string) {
    const r = await this.q('UPDATE crm_activities SET done = true, done_at = now() WHERE id = $1 AND company_id = $2 AND NOT done RETURNING id', [id, companyId]);
    if (!r[0]) { if (!(await this.q('SELECT 1 FROM crm_activities WHERE id = $1 AND company_id = $2', [id, companyId]))[0]) throw new NotFoundException('Activity not found'); throw new ConflictException('Already completed'); }
    await this.audit.record({ entity: 'crm_activity', entityId: id, action: 'complete', after: {}, companyId, actor: who(user) });
    return (await this.activities(companyId, {})).find((a) => a.id === id)!;
  }

  /** Dashboard: weighted pipeline by stage, win rate, average sales cycle and lead funnel. */
  async summary(companyId: string) {
    const stages = await this.stages(companyId);
    const open = await this.q(`SELECT stage_id AS "stageId", amount::text AS amount FROM crm_opportunities WHERE company_id = $1 AND status = 'open'`, [companyId]);
    const p = pipeline(stages.filter((s) => s.kind === 'open').map((s) => ({ id: s.id as string, probability: s.probability as string })), open as { stageId: string; amount: string }[]);
    const closed = (await this.q(`SELECT status, count(*)::int AS n, COALESCE(sum(amount), 0)::text AS amount, COALESCE(avg(extract(epoch FROM closed_at - created_at) / 86400), 0)::float8 AS days FROM crm_opportunities WHERE company_id = $1 AND status <> 'open' GROUP BY status`, [companyId]));
    const won = closed.find((r) => r.status === 'won'); const lost = closed.find((r) => r.status === 'lost');
    const leads = await this.q(`SELECT status, count(*)::int AS n FROM crm_leads WHERE company_id = $1 GROUP BY status`, [companyId]);
    const overdue = (await this.q(`SELECT count(*)::int AS n FROM crm_activities WHERE company_id = $1 AND NOT done AND due_date < $2::date`, [companyId, today()]))[0]!.n as number;
    return { pipeline: { ...p, rows: p.rows.map((r) => ({ ...r, stage: stages.find((s) => s.id === r.stageId)?.name })) }, winRate: winRate((won?.n as number) ?? 0, (lost?.n as number) ?? 0), wonAmount: (won?.amount as string) ?? '0.00', avgCycleDays: won ? Math.round((won.days as number) * 10) / 10 : null, leads: Object.fromEntries(leads.map((l) => [l.status as string, l.n as number])), overdueActivities: overdue };
  }
}
