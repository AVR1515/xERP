import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { LocaleService } from '../locale/locale.service';
import { eliminate, isPnl, statements, translate, type AccType, type Bal } from './con-rules';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const who = (u: AuthUser) => ({ id: u.id, email: u.email });

@Injectable()
export class ConService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly locale: LocaleService) {}
  private q(sql: string, p: unknown[] = []) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }
  private canSee(u: AuthUser, companyId: string) { if (u.companyAccess !== 'all' && !u.companyAccess.includes(companyId)) throw new ForbiddenException('You have no access to a member company'); }
  private async row(companyId: string, id: string) { const g = (await this.q('SELECT id, company_id, code, name, currency FROM con_groups WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!g) throw new NotFoundException('Consolidation group not found'); return g; }

  groups(companyId: string) { return this.q(`SELECT g.id, g.code, g.name, g.currency, (SELECT count(*) FROM con_members m WHERE m.group_id = g.id)::int AS members FROM con_groups g WHERE g.company_id = $1 ORDER BY g.code`, [companyId]); }
  async create(companyId: string, user: AuthUser, i: { code: string; name: string; currency: string }) {
    if (!(await this.q('SELECT 1 FROM loc_currencies WHERE code = $1', [i.currency]))[0]) throw new BadRequestException('Unknown currency'); const id = uuidv7();
    try { await this.q('INSERT INTO con_groups (id, company_id, code, name, currency, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, i.code, i.name, i.currency, user.id]); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('The group code already exists'); throw e; }
    await this.audit.record({ entity: 'con_group', entityId: id, action: 'create', after: i, companyId, actor: who(user) }); return this.get(companyId, id);
  }
  async get(companyId: string, id: string): Promise<Row> {
    const g = await this.row(companyId, id);
    const members = await this.q(`SELECT m.company_id, c.code, c.name, c.base_currency, m.ownership_pct::text AS ownership_pct, m.method FROM con_members m JOIN org_companies c ON c.id = m.company_id WHERE m.group_id = $1 ORDER BY c.code`, [id]);
    const maps = await this.q(`SELECT mp.id, mp.company_id, mp.account_id, a.code AS account_code, a.name AS account_name, mp.group_code FROM con_account_maps mp JOIN gl_accounts a ON a.id = mp.account_id WHERE mp.group_id = $1 ORDER BY mp.group_code`, [id]);
    const rules = await this.q('SELECT id, name, debit_code, credit_code FROM con_elim_rules WHERE group_id = $1 ORDER BY name', [id]);
    const adjustments = await this.q('SELECT id, adj_date::text AS adj_date, description, lines FROM con_adjustments WHERE group_id = $1 ORDER BY adj_date, created_at', [id]);
    return { ...g, members, maps, rules, adjustments };
  }
  async setMember(companyId: string, user: AuthUser, id: string, member: string, i: { ownershipPct?: string; method?: string }) {
    await this.row(companyId, id); this.canSee(user, member); if (!(await this.q('SELECT 1 FROM org_companies WHERE id = $1 AND deleted_at IS NULL', [member]))[0]) throw new NotFoundException('Company not found');
    await this.q(`INSERT INTO con_members (group_id, company_id, ownership_pct, method) VALUES ($1,$2,COALESCE($3,100),COALESCE($4,'full')) ON CONFLICT (group_id, company_id) DO UPDATE SET ownership_pct = COALESCE($3, con_members.ownership_pct), method = COALESCE($4, con_members.method)`, [id, member, i.ownershipPct ?? null, i.method ?? null]);
    await this.audit.record({ entity: 'con_group', entityId: id, action: 'member', after: { member, ...i }, companyId, actor: who(user) }); return this.get(companyId, id);
  }
  async removeMember(companyId: string, user: AuthUser, id: string, member: string) {
    await this.row(companyId, id); await this.q('DELETE FROM con_account_maps WHERE group_id = $1 AND company_id = $2', [id, member]); await this.q('DELETE FROM con_members WHERE group_id = $1 AND company_id = $2', [id, member]);
    await this.audit.record({ entity: 'con_group', entityId: id, action: 'remove-member', after: { member }, companyId, actor: who(user) }); return this.get(companyId, id);
  }
  async addMap(companyId: string, user: AuthUser, id: string, i: { companyId: string; accountId: string; groupCode: string }) {
    await this.row(companyId, id); if (!(await this.q('SELECT 1 FROM con_members WHERE group_id = $1 AND company_id = $2', [id, i.companyId]))[0]) throw new BadRequestException('The company is not a member of the group');
    if (!(await this.q('SELECT 1 FROM gl_accounts WHERE id = $1 AND company_id = $2', [i.accountId, i.companyId]))[0]) throw new BadRequestException('The account does not belong to that company');
    await this.q('INSERT INTO con_account_maps (id, group_id, company_id, account_id, group_code) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (group_id, account_id) DO UPDATE SET group_code = $5', [uuidv7(), id, i.companyId, i.accountId, i.groupCode]);
    await this.audit.record({ entity: 'con_group', entityId: id, action: 'map', after: i, companyId, actor: who(user) }); return this.get(companyId, id);
  }
  async removeMap(companyId: string, user: AuthUser, id: string, mapId: string) { await this.row(companyId, id); await this.q('DELETE FROM con_account_maps WHERE id = $1 AND group_id = $2', [mapId, id]); await this.audit.record({ entity: 'con_group', entityId: id, action: 'unmap', after: { mapId }, companyId, actor: who(user) }); return this.get(companyId, id); }
  async addRule(companyId: string, user: AuthUser, id: string, i: { name: string; debitCode: string; creditCode: string }) {
    await this.row(companyId, id); if (i.debitCode === i.creditCode) throw new BadRequestException('The two accounts of a rule must differ');
    await this.q('INSERT INTO con_elim_rules (id, group_id, name, debit_code, credit_code) VALUES ($1,$2,$3,$4,$5)', [uuidv7(), id, i.name, i.debitCode, i.creditCode]);
    await this.audit.record({ entity: 'con_group', entityId: id, action: 'rule', after: i, companyId, actor: who(user) }); return this.get(companyId, id);
  }
  async removeRule(companyId: string, user: AuthUser, id: string, ruleId: string) { await this.row(companyId, id); await this.q('DELETE FROM con_elim_rules WHERE id = $1 AND group_id = $2', [ruleId, id]); await this.audit.record({ entity: 'con_group', entityId: id, action: 'unrule', after: { ruleId }, companyId, actor: who(user) }); return this.get(companyId, id); }
  async addAdjustment(companyId: string, user: AuthUser, id: string, i: { date: string; description: string; lines: { code: string; debit?: string; credit?: string }[] }) {
    await this.row(companyId, id); let dr = D(0), cr = D(0);
    for (const l of i.lines) { if ((l.debit && l.credit) || (!l.debit && !l.credit)) throw new BadRequestException('Each line needs either a debit or a credit'); dr = dr.plus(l.debit ?? 0); cr = cr.plus(l.credit ?? 0); }
    if (!dr.eq(cr) || dr.isZero()) throw new BadRequestException('The adjustment does not balance');
    await this.q('INSERT INTO con_adjustments (id, group_id, adj_date, description, lines, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), id, i.date, i.description, JSON.stringify(i.lines), user.id]);
    await this.audit.record({ entity: 'con_group', entityId: id, action: 'adjust', after: { date: i.date, total: dr.toFixed(2) }, companyId, actor: who(user) }); return this.get(companyId, id);
  }
  async removeAdjustment(companyId: string, user: AuthUser, id: string, adjId: string) { await this.row(companyId, id); await this.q('DELETE FROM con_adjustments WHERE id = $1 AND group_id = $2', [adjId, id]); await this.audit.record({ entity: 'con_group', entityId: id, action: 'unadjust', after: { adjId }, companyId, actor: who(user) }); return this.get(companyId, id); }

  private async rate(owner: string, member: string, from: string, to: string, date: string): Promise<Decimal> {
    if (from === to) return D(1);
    const r = (await this.locale.findRate(owner, from, to, date)) ?? (await this.locale.findRate(member, from, to, date));
    if (!r) throw new BadRequestException(`No exchange rate ${from}->${to} on or before ${date}`); return r.rate;
  }
  private async avgRate(owner: string, from: string, to: string, start: string, end: string, closing: Decimal): Promise<Decimal> {
    if (from === to) return D(1);
    const r = (await this.q(`SELECT avg(rate)::text AS a FROM loc_exchange_rates WHERE company_id = $1 AND from_currency = $2 AND to_currency = $3 AND rate_date BETWEEN $4 AND $5`, [owner, from, to, start, end]))[0];
    return r?.a ? D(r.a as string) : closing;
  }
  private async memberBalances(companyId: string, asOf: string, from: string, maps: Map<string, string>): Promise<Bal[]> {
    const rows = await this.q(`SELECT a.id, a.code, a.name, a.type,
        COALESCE(sum(CASE WHEN a.type IN ('revenue','expense') AND (j.entry_date < $3::date OR j.kind = 'closing') THEN 0 ELSE l.debit_base - l.credit_base END), 0)::text AS bal,
        COALESCE(sum(CASE WHEN a.type IN ('revenue','expense') AND (j.entry_date < $3::date OR j.kind = 'closing') THEN l.debit_base - l.credit_base ELSE 0 END), 0)::text AS prior
      FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id JOIN gl_accounts a ON a.id = l.account_id
      WHERE j.company_id = $1 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.entry_date <= $2::date GROUP BY a.id, a.code, a.name, a.type`, [companyId, asOf, from]);
    const out = new Map<string, Bal>(); let prior = D(0);
    for (const r of rows) { prior = prior.plus(r.prior as string); const amt = D(r.bal as string); if (amt.isZero()) continue; const code = maps.get(r.id as string) ?? (r.code as string);
      const cur = out.get(code); out.set(code, { code, name: cur?.name ?? (r.name as string), type: (cur?.type ?? r.type) as AccType, amount: D(cur?.amount ?? 0).plus(amt).toFixed(6) }); }
    if (!prior.isZero()) out.set('RE-PRIOR', { code: 'RE-PRIOR', name: 'Retained earnings (prior periods)', type: 'equity', amount: prior.toFixed(6) });
    return [...out.values()];
  }

  /** Consolidated trial balance: translate each member, apply ownership, add intercompany eliminations and manual adjustments. */
  async consolidate(companyId: string, user: AuthUser, id: string, q: { asOf: string; from?: string }) {
    const g = await this.row(companyId, id); const reporting = g.currency as string; const from = q.from ?? `${q.asOf.slice(0, 4)}-01-01`;
    const members = await this.q(`SELECT m.company_id, c.code, c.name, c.base_currency, m.ownership_pct::text AS pct, m.method FROM con_members m JOIN org_companies c ON c.id = m.company_id WHERE m.group_id = $1 ORDER BY c.code`, [id]);
    if (!members.length) throw new BadRequestException('The group has no members');
    const mapRows = await this.q('SELECT company_id, account_id, group_code FROM con_account_maps WHERE group_id = $1', [id]);
    const cell = new Map<string, Record<string, string>>(); const meta = new Map<string, { name: string; type: AccType }>(); const memberOut: Row[] = [];
    for (const m of members) {
      const mid = m.company_id as string; this.canSee(user, mid); const cur = m.base_currency as string;
      const maps = new Map(mapRows.filter((r) => r.company_id === mid).map((r) => [r.account_id as string, r.group_code as string]));
      const closing = await this.rate(companyId, mid, cur, reporting, q.asOf); const avg = await this.avgRate(companyId, cur, reporting, from, q.asOf, closing);
      const pct = D(m.pct as string).div(100); const proportional = m.method === 'proportional';
      const t = translate(await this.memberBalances(mid, q.asOf, from, maps), closing.toString(), avg.toString(), proportional ? pct.toString() : '1');
      const rows = D(t.cta).isZero() ? t.rows : [...t.rows, { code: 'CTA', name: 'Cumulative translation adjustment', type: 'equity' as AccType, amount: t.cta }];
      for (const r of rows) { if (D(r.amount).isZero()) continue; meta.set(r.code, meta.get(r.code) ?? { name: r.name, type: r.type }); const c = cell.get(r.code) ?? {}; c[mid] = D(c[mid] ?? 0).plus(r.amount).toFixed(2); cell.set(r.code, c); }
      const net = t.rows.filter((r) => r.type === 'asset' || r.type === 'liability').reduce((a, r) => a.plus(r.amount), D(0));
      memberOut.push({ companyId: mid, code: m.code, name: m.name, currency: cur, method: m.method, ownershipPct: m.pct, closingRate: closing.toSignificantDigits(10).toFixed(), averageRate: avg.toSignificantDigits(10).toFixed(), cta: t.cta, nci: proportional ? '0.00' : D(1).minus(pct).times(net).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2) });
    }
    const combined: Record<string, string> = {}; for (const [code, c] of cell) combined[code] = Object.values(c).reduce((a, v) => a.plus(v), D(0)).toFixed(2);
    const rules = await this.q('SELECT name, debit_code, credit_code FROM con_elim_rules WHERE group_id = $1 ORDER BY name', [id]); const elim: Record<string, Decimal> = {}; const elimOut = [];
    const run: Record<string, string> = { ...combined };
    for (const r of rules) { const e = eliminate({ name: r.name as string, debitCode: r.debit_code as string, creditCode: r.credit_code as string }, run); elimOut.push(e); const a = D(e.eliminated); if (a.isZero()) continue;
      elim[e.debitCode] = (elim[e.debitCode] ?? D(0)).plus(a); elim[e.creditCode] = (elim[e.creditCode] ?? D(0)).minus(a); run[e.debitCode] = D(run[e.debitCode] ?? 0).plus(a).toFixed(2); run[e.creditCode] = D(run[e.creditCode] ?? 0).minus(a).toFixed(2); }
    const adjs = await this.q('SELECT lines FROM con_adjustments WHERE group_id = $1 AND adj_date <= $2::date', [id, q.asOf]); const adj: Record<string, Decimal> = {};
    for (const a of adjs) for (const l of a.lines as { code: string; debit?: string; credit?: string }[]) adj[l.code] = (adj[l.code] ?? D(0)).plus(l.debit ?? 0).minus(l.credit ?? 0);
    const codes = new Set([...cell.keys(), ...Object.keys(elim), ...Object.keys(adj)]);
    const accTypes = (await this.q(`SELECT DISTINCT ON (a.code) a.code, a.name, a.type FROM gl_accounts a JOIN con_members m ON m.company_id = a.company_id WHERE m.group_id = $1 AND a.deleted_at IS NULL ORDER BY a.code`, [id]));
    for (const c of codes) if (!meta.has(c)) { const a = accTypes.find((x) => x.code === c); if (!a) throw new BadRequestException(`Unknown group account code ${c}`); meta.set(c, { name: a.name as string, type: a.type as AccType }); }
    const rows = [...codes].sort().map((code) => { const m = meta.get(code)!; const e = elim[code] ?? D(0); const a = adj[code] ?? D(0);
      return { code, name: m.name, type: m.type, members: cell.get(code) ?? {}, combined: D(combined[code] ?? 0).toFixed(2), eliminations: e.toFixed(2), adjustments: a.toFixed(2), consolidated: D(combined[code] ?? 0).plus(e).plus(a).toFixed(2) }; });
    const debit = rows.reduce((s, r) => D(r.consolidated).gt(0) ? s.plus(r.consolidated) : s, D(0)); const credit = rows.reduce((s, r) => D(r.consolidated).lt(0) ? s.plus(D(r.consolidated).abs()) : s, D(0));
    return { group: { id, code: g.code, name: g.name }, currency: reporting, asOf: q.asOf, from, members: memberOut, rows, eliminations: elimOut, totals: { debit: debit.toFixed(2), credit: credit.toFixed(2), balanced: debit.minus(credit).abs().lt('0.005') }, statements: statements(rows), nci: memberOut.reduce((s, m) => s.plus(m.nci as string), D(0)).toFixed(2), pnlTypes: rows.filter((r) => isPnl(r.type)).length };
  }
}
