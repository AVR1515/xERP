import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { GlService } from '../gl/gl.service';
import { PostingService } from '../gl/posting.service';
import { balanced, entryLines, type GlAccounts } from './inv-gl-rules';

const D = (v: unknown) => new Decimal(String(v ?? 0));
const day = (v: unknown): string => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const EVENT = 'inv.cost_entry';
const FIELDS = { inventoryAccountId: 'inventory_account_id', cogsAccountId: 'cogs_account_id', grniAccountId: 'grni_account_id', adjustmentAccountId: 'adjustment_account_id', ppvAccountId: 'ppv_account_id', revaluationAccountId: 'revaluation_account_id' } as const;
const EXPECT: Record<keyof typeof FIELDS, string[]> = { inventoryAccountId: ['asset'], cogsAccountId: ['expense'], grniAccountId: ['liability'], adjustmentAccountId: ['expense'], ppvAccountId: ['expense'], revaluationAccountId: ['expense', 'revenue'] };
const PENDING = `FROM inv_cost_entries e WHERE e.company_id = $1 AND e.kind <> 'opening' AND (e.value <> 0 OR e.variance <> 0)
  AND NOT EXISTS (SELECT 1 FROM gl_events g WHERE g.company_id = e.company_id AND g.event_type = '${EVENT}' AND g.source_ref = e.id::text AND g.status = 'posted')`;

export type InvGlSettings = { [K in keyof typeof FIELDS]: string | null } & { autoPost: boolean };

@Injectable()
export class InvGlService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly gl: GlService, private readonly posting: PostingService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  async getSettings(companyId: string): Promise<InvGlSettings> {
    const r = (await this.q('SELECT * FROM inv_gl_settings WHERE company_id = $1', [companyId]))[0];
    const out = { autoPost: r?.auto_post ?? true } as InvGlSettings;
    for (const [k, col] of Object.entries(FIELDS)) (out as unknown as Record<string, unknown>)[k] = r?.[col] ?? null;
    return out;
  }
  async setSettings(companyId: string, i: Partial<InvGlSettings>) {
    const cur = await this.getSettings(companyId);
    const next = { ...cur, ...i } as InvGlSettings;
    for (const k of Object.keys(FIELDS) as (keyof typeof FIELDS)[]) {
      const id = next[k];
      if (!id) continue;
      const a = (await this.q('SELECT type, is_postable, status FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]))[0];
      if (!a) throw new BadRequestException(`${k}: account not found`);
      if (!a.is_postable || a.status !== 'active') throw new BadRequestException(`${k}: the account must be an active, postable account`);
      if (!EXPECT[k].includes(a.type)) throw new BadRequestException(`${k}: expected an account of type ${EXPECT[k].join(' or ')}, got ${a.type}`);
    }
    await this.pool.query(`INSERT INTO inv_gl_settings (company_id, inventory_account_id, cogs_account_id, grni_account_id, adjustment_account_id, ppv_account_id, revaluation_account_id, auto_post)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (company_id) DO UPDATE SET inventory_account_id = EXCLUDED.inventory_account_id, cogs_account_id = EXCLUDED.cogs_account_id, grni_account_id = EXCLUDED.grni_account_id,
        adjustment_account_id = EXCLUDED.adjustment_account_id, ppv_account_id = EXCLUDED.ppv_account_id, revaluation_account_id = EXCLUDED.revaluation_account_id, auto_post = EXCLUDED.auto_post, updated_at = now()`,
      [companyId, next.inventoryAccountId, next.cogsAccountId, next.grniAccountId, next.adjustmentAccountId, next.ppvAccountId, next.revaluationAccountId, next.autoPost]);
    await this.audit.record({ entity: 'inv_gl_settings', entityId: companyId, action: 'update', before: cur, after: next, companyId });
    return next;
  }

  /** One-click setup on the standard chart: creates the missing inventory accounts and maps all of them. */
  async setup(companyId: string) {
    const accts = await this.gl.listAccounts(companyId) as { id: string; code: string }[];
    const byCode = new Map(accts.map((a) => [a.code, a.id]));
    const need = async (code: string, name: string, type: 'asset' | 'liability' | 'expense', parent: string) => {
      if (byCode.has(code)) return byCode.get(code)!;
      const parentId = byCode.get(parent) ?? null;
      const a = await this.gl.createAccount(companyId, { code, name, type, parentId, isPostable: true });
      byCode.set(code, a.id); return a.id as string;
    };
    const inventory = byCode.get('1300'), cogs = byCode.get('5100');
    if (!inventory || !cogs) throw new BadRequestException('Seed the standard chart of accounts first (accounts 1300 Inventory and 5100 Cost of goods sold are required)');
    return this.setSettings(companyId, {
      inventoryAccountId: inventory, cogsAccountId: cogs,
      grniAccountId: await need('2150', 'Goods received not invoiced', 'liability', '2000'),
      adjustmentAccountId: await need('5200', 'Inventory adjustments and shrinkage', 'expense', '5000'),
      ppvAccountId: await need('5300', 'Purchase price variance', 'expense', '5000'),
      revaluationAccountId: await need('5400', 'Inventory revaluation', 'expense', '5000'),
    });
  }

  private async complete(companyId: string): Promise<GlAccounts | null> {
    const s = await this.getSettings(companyId);
    if (!s.inventoryAccountId || !s.cogsAccountId || !s.grniAccountId || !s.adjustmentAccountId || !s.ppvAccountId || !s.revaluationAccountId) return null;
    return { inventory: s.inventoryAccountId, cogs: s.cogsAccountId, grni: s.grniAccountId, adjustment: s.adjustmentAccountId, ppv: s.ppvAccountId, revaluation: s.revaluationAccountId };
  }

  /** Valuation entries that have no posted journal yet (never sent, or whose event failed). */
  async pending(companyId: string) {
    return this.q(`SELECT e.id, e.entry_no, e.kind, e.entry_date, p.sku, e.value, e.variance,
        (SELECT g.error FROM gl_events g WHERE g.company_id = e.company_id AND g.event_type = '${EVENT}' AND g.source_ref = e.id::text AND g.status = 'failed') AS error
      ${PENDING.replace('FROM inv_cost_entries e WHERE', 'FROM inv_cost_entries e JOIN md_products p ON p.id = e.product_id WHERE')} ORDER BY e.entry_no LIMIT 500`, [companyId]);
  }

  /** Sends every pending valuation entry to the posting engine (one journal per entry, idempotent per entry id). */
  async postPending(companyId: string, limit = 500) {
    const accounts = await this.complete(companyId);
    if (!accounts) return { configured: false, posted: 0, failed: 0 };
    const cur = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
    const rows = await this.q(`SELECT e.id, e.entry_no, e.kind, e.entry_date, e.value, e.variance, e.memo, p.sku, COALESCE(v.method = 'standard', false) AS is_standard,
        COALESCE((SELECT t.code = 'VENDOR_RETURN' FROM inv_stock_moves m JOIN inv_movement_types t ON t.id = m.movement_type_id WHERE m.id = e.move_id), false) AS vendor_return,
        COALESCE((SELECT t.code = 'PRODUCTION_ISSUE' FROM inv_stock_moves m JOIN inv_movement_types t ON t.id = m.movement_type_id WHERE m.id = e.move_id), false) AS prod_issue,
        COALESCE((SELECT t.code = 'PRODUCTION_RECEIPT' FROM inv_stock_moves m JOIN inv_movement_types t ON t.id = m.movement_type_id WHERE m.id = e.move_id), false) AS prod_receipt,
        COALESCE((SELECT t.code = 'CUSTOMER_RETURN' FROM inv_stock_moves m JOIN inv_movement_types t ON t.id = m.movement_type_id WHERE m.id = e.move_id), false) AS customer_return
      FROM inv_cost_entries e JOIN md_products p ON p.id = e.product_id LEFT JOIN inv_product_valuation v ON v.product_id = e.product_id
      WHERE e.id IN (SELECT e.id ${PENDING}) ORDER BY e.entry_no LIMIT $2`, [companyId, limit]);
    accounts.wip = ((await this.q('SELECT wip_account_id FROM mfg_settings WHERE company_id = $1', [companyId]))[0]?.wip_account_id as string | null | undefined) ?? null;
    let posted = 0, failed = 0;
    for (const e of rows) {
      const memo = `Inventory ${e.kind} · ${e.sku}${e.memo ? ` · ${e.memo}` : ''}`;
      const lines = entryLines({ kind: e.kind, value: D(e.value).toFixed(2), variance: D(e.variance).toFixed(2), isStandard: e.is_standard, returnToVendor: e.vendor_return, returnFromCustomer: e.customer_return, productionIssue: e.prod_issue, productionReceipt: e.prod_receipt }, accounts, memo);
      if (!lines || !balanced(lines)) { failed++; continue; }
      try {
        const ev = await this.posting.emit(companyId, { eventType: EVENT, sourceModule: 'inv', sourceRef: e.id, date: day(e.entry_date), currency: cur, payload: { entryId: e.id, kind: e.kind, _journal: { description: memo, lines } } });
        if (ev.status === 'posted') posted++; else failed++;
      } catch { failed++; }
    }
    return { configured: true, posted, failed };
  }

  /** Best-effort automatic posting after an inventory transaction; never fails the caller. */
  async autoPost(companyId: string) {
    try { if ((await this.getSettings(companyId)).autoPost) await this.postPending(companyId); } catch { /* entries stay pending and show in the reconciliation */ }
  }

  /**
   * Compares the valuation sub-ledger with the general-ledger balance of the inventory account.
   * difference = GL balance − sub-ledger value; it is explained by entries not yet posted and by journals that did not come from inventory.
   */
  async reconcile(companyId: string, asOf?: string) {
    const s = await this.getSettings(companyId);
    const cut = asOf ?? '9999-12-31';
    const sub = (await this.q(`SELECT COALESCE(sum(value), 0) AS v, count(*)::int AS n FROM inv_cost_entries WHERE company_id = $1 AND entry_date <= $2::date`, [companyId, cut]))[0];
    const posted = (await this.q(`SELECT COALESCE(sum(e.value), 0) AS v FROM inv_cost_entries e WHERE e.company_id = $1 AND e.entry_date <= $2::date AND EXISTS (SELECT 1 FROM gl_events g WHERE g.company_id = e.company_id AND g.event_type = '${EVENT}' AND g.source_ref = e.id::text AND g.status = 'posted')`, [companyId, cut]))[0];
    const positions = (await this.q('SELECT COALESCE(sum(value), 0) AS v FROM inv_valuation_positions WHERE company_id = $1', [companyId]))[0];
    let gl = { total: new Decimal(0), fromInventory: new Decimal(0) };
    let other: unknown[] = [];
    if (s.inventoryAccountId) {
      const base = `FROM gl_journal_lines jl JOIN gl_journals j ON j.id = jl.journal_id WHERE j.company_id = $1 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.book_id = (SELECT id FROM gl_books WHERE company_id = $1 AND is_primary) AND jl.account_id = $2 AND j.entry_date <= $3::date`;
      const t = (await this.q(`SELECT COALESCE(sum(jl.debit_base - jl.credit_base), 0) AS v ${base}`, [companyId, s.inventoryAccountId, cut]))[0];
      const f = (await this.q(`SELECT COALESCE(sum(jl.debit_base - jl.credit_base), 0) AS v ${base} AND j.source = 'event:${EVENT}'`, [companyId, s.inventoryAccountId, cut]))[0];
      gl = { total: D(t.v), fromInventory: D(f.v) };
      other = await this.q(`SELECT j.number, j.entry_date, j.source, j.description, round(jl.debit_base - jl.credit_base, 2)::text AS amount ${base} AND j.source <> 'event:${EVENT}' ORDER BY j.entry_date DESC, j.number DESC LIMIT 50`, [companyId, s.inventoryAccountId, cut]);
    }
    const subV = D(sub.v), pending = subV.minus(posted.v), otherV = gl.total.minus(gl.fromInventory);
    const diff = gl.total.minus(subV);
    return {
      asOf: asOf ?? null, configured: !!s.inventoryAccountId,
      subledgerValue: subV.toFixed(2), positionsValue: D(positions.v).toFixed(2), postedToGl: D(posted.v).toFixed(2), pendingValue: pending.toFixed(2),
      glBalance: gl.total.toFixed(2), glFromInventory: gl.fromInventory.toFixed(2), glOther: otherV.toFixed(2), otherJournals: other,
      difference: diff.toFixed(2), reconciled: s.inventoryAccountId ? diff.isZero() && (asOf !== undefined || D(positions.v).eq(subV)) : false,
    };
  }
}
