import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { ValuationService } from '../inv/valuation.service';
import { NumberingService } from '../platform/numbering.service';
import { borneBy, customsFees, dutyOf, INCOTERMS, isIncoterm, landedByLine, lineValue, missingDocs, percentToRate, pickTariff, REQUIRED_DOCS, sellerPaysDuty, termFitsMode, type CostKind, type Tariff } from './trade-rules';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class TradeService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly valuation: ValuationService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }
  private async number(companyId: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'TRADE_IMPORT', today(), c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'TRADE_IMPORT', format: 'IM-{N:5}', reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'TRADE_IMPORT', today(), c);
    }
  }

  incoterms() { return Object.entries(INCOTERMS).map(([code, v]) => ({ code, seaOnly: v.sea, sellerBears: v.seller, riskTransfer: v.risk })); }

  // ---- tariff schedule -----------------------------------------------------------------------------------------------
  tariffs(companyId: string) { return this.q(`SELECT id, hts_code, description, origin_country, (duty_rate * 100)::numeric(9,4)::text AS duty_percent, valid_from::text AS valid_from, valid_to::text AS valid_to FROM trade_tariffs WHERE company_id = $1 ORDER BY hts_code, valid_from DESC`, [companyId]); }
  async addTariff(companyId: string, user: AuthUser, i: { htsCode: string; description: string; originCountry?: string | null; dutyPercent: string; validFrom: string; validTo?: string | null }) {
    if (i.validTo && i.validTo < i.validFrom) throw new BadRequestException('validTo is before validFrom');
    const rate = percentToRate(i.dutyPercent); if (D(rate).gt(5)) throw new BadRequestException('Duty rate is too high');
    const id = uuidv7();
    await this.q('INSERT INTO trade_tariffs (id, company_id, hts_code, description, origin_country, duty_rate, valid_from, valid_to) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.htsCode, i.description, i.originCountry ?? null, rate, i.validFrom, i.validTo ?? null]);
    await this.audit.record({ entity: 'trade_tariff', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return (await this.tariffs(companyId)).find((t) => t.id === id)!;
  }

  // ---- import files -------------------------------------------------------------------------------------------------------
  list(companyId: string, status?: string) {
    return this.q(`SELECT i.id, i.number, i.incoterm, i.mode, i.currency, i.origin_country, i.port, i.status, i.entry_no, i.expected_arrival::text AS expected_arrival, p.legal_name AS supplier,
        (SELECT COALESCE(sum(value_base), 0)::text FROM trade_import_lines l WHERE l.import_id = i.id) AS value FROM trade_imports i LEFT JOIN md_parties p ON p.id = i.supplier_id
        WHERE i.company_id = $1 AND ($2::text IS NULL OR i.status = $2) ORDER BY i.created_at DESC LIMIT 500`, [companyId, status ?? null]);
  }
  private async head(companyId: string, id: string, c?: PoolClient, lock = false) {
    const h = (await this.q(`SELECT * FROM trade_imports WHERE id = $1 AND company_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, companyId], c))[0];
    if (!h) throw new NotFoundException('Import file not found'); return h;
  }
  async create(companyId: string, user: AuthUser, i: { supplierId?: string | null; poId?: string | null; incoterm: string; mode?: string; currency?: string; fxRate?: string; originCountry: string; port?: string | null; expectedArrival?: string | null; lines: { productId: string; htsCode: string; qty: string; unitValue: string }[] }) {
    const mode = i.mode ?? 'sea';
    if (!isIncoterm(i.incoterm)) throw new BadRequestException(`Unknown incoterm ${i.incoterm}`);
    if (!termFitsMode(i.incoterm, mode)) throw new BadRequestException(`${i.incoterm} is only for sea transport`);
    if (i.originCountry === 'US') throw new BadRequestException('Origin country must be foreign');
    const fx = i.fxRate ?? '1'; if ((i.currency ?? 'USD') === 'USD' && !D(fx).eq(1)) throw new BadRequestException('USD imports use an FX rate of 1');
    const prods = await this.q('SELECT id FROM md_products WHERE company_id = $1 AND id = ANY($2)', [companyId, i.lines.map((l) => l.productId)]);
    if (prods.length !== new Set(i.lines.map((l) => l.productId)).size) throw new BadRequestException('Unknown product');
    if (i.supplierId && !(await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2', [i.supplierId, companyId]))[0]) throw new BadRequestException('Unknown supplier');
    const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, c);
      await this.q('INSERT INTO trade_imports (id, company_id, number, supplier_id, po_id, incoterm, mode, currency, fx_rate, origin_country, port, expected_arrival, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [id, companyId, no, i.supplierId ?? null, i.poId ?? null, i.incoterm, mode, i.currency ?? 'USD', fx, i.originCountry, i.port ?? null, i.expectedArrival ?? null, user.id], c);
      for (const l of i.lines) await this.q('INSERT INTO trade_import_lines (id, import_id, product_id, hts_code, qty, unit_value, value_base) VALUES ($1,$2,$3,$4,$5,$6,$7)', [uuidv7(), id, l.productId, l.htsCode, l.qty, l.unitValue, lineValue(l.qty, l.unitValue, fx)], c);
      for (const d of REQUIRED_DOCS) await this.q('INSERT INTO trade_import_docs (import_id, doc_type) VALUES ($1,$2)', [id, d], c);
      await this.audit.record({ entity: 'trade_import', entityId: id, action: 'create', after: { number: no, incoterm: i.incoterm, lines: i.lines.length }, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }
  async get(companyId: string, id: string) {
    const h = await this.head(companyId, id);
    const lines = await this.q(`SELECT l.id, l.product_id, p.sku, l.hts_code, l.qty::text AS qty, l.unit_value::text AS unit_value, l.value_base::text AS value, (l.duty_rate * 100)::numeric(9,4)::text AS duty_percent, l.duty::text AS duty FROM trade_import_lines l JOIN md_products p ON p.id = l.product_id WHERE l.import_id = $1 ORDER BY l.id`, [id]);
    const costs = await this.q('SELECT id, kind, description, amount::text AS amount, borne_by FROM trade_import_costs WHERE import_id = $1 ORDER BY id', [id]);
    const docs = await this.q('SELECT doc_type, reference, received FROM trade_import_docs WHERE import_id = $1 ORDER BY doc_type', [id]);
    return { id, number: h.number, status: h.status, incoterm: h.incoterm, mode: h.mode, currency: h.currency, fxRate: String(h.fx_rate), originCountry: h.origin_country, port: h.port, entryNo: h.entry_no, landedCostId: h.landed_cost_id, risk: INCOTERMS[h.incoterm as string]?.risk, lines, costs, docs, landed: this.landedFrom(h, lines, costs) };
  }
  /** Duty and fees are frozen from the filing; before that they are an estimate from today's tariff (see estimate). */
  private landedFrom(h: Row, lines: Row[], costs: Row[]) {
    const value = lines.reduce((a, l) => a.plus(l.value as string), D(0));
    const duty = lines.reduce((a, l) => a.plus(l.duty as string), D(0));
    const filed = h.status !== 'draft' && h.status !== 'cancelled';
    const fees = filed ? customsFees(value.toFixed(2), h.mode as string) : { mpf: '0.00', hmf: '0.00' };
    const dutyBuyer = sellerPaysDuty(h.incoterm as string) ? D(0) : duty;
    const feesBuyer = sellerPaysDuty(h.incoterm as string) ? D(0) : D(fees.mpf).plus(fees.hmf);
    const buyerCosts = costs.filter((x) => x.borne_by === 'buyer').reduce((a, x) => a.plus(x.amount as string), D(0));
    const extra = dutyBuyer.plus(feesBuyer).plus(buyerCosts);
    const per = landedByLine(lines.map((l) => ({ id: l.id as string, value: l.value as string, qty: l.qty as string })), extra.toFixed(2));
    return { goodsValue: value.toFixed(2), duty: duty.toFixed(2), mpf: fees.mpf, hmf: fees.hmf, buyerCosts: buyerCosts.toFixed(2), sellerCosts: costs.filter((x) => x.borne_by === 'seller').reduce((a, x) => a.plus(x.amount as string), D(0)).toFixed(2), totalLanded: value.plus(extra).toFixed(2), lines: per };
  }

  async addCost(companyId: string, user: AuthUser, id: string, i: { kind: CostKind; description: string; amount: string }) {
    const h = await this.head(companyId, id);
    if (['landed', 'cancelled'].includes(h.status as string)) throw new ConflictException('The file is closed');
    const by = borneBy(h.incoterm as string, i.kind); // who owes it follows the incoterm; seller-borne charges are informational
    const cid = uuidv7();
    await this.q('INSERT INTO trade_import_costs (id, import_id, kind, description, amount, borne_by) VALUES ($1,$2,$3,$4,$5,$6)', [cid, id, i.kind, i.description, D(i.amount).toFixed(2), by]);
    await this.audit.record({ entity: 'trade_import', entityId: id, action: 'add_cost', after: { ...i, borneBy: by }, companyId, actor: who(user) });
    return this.get(companyId, id);
  }
  async setDoc(companyId: string, user: AuthUser, id: string, i: { docType: string; reference?: string | null; received: boolean }) {
    const h = await this.head(companyId, id); if (['landed', 'cancelled'].includes(h.status as string)) throw new ConflictException('The file is closed');
    await this.q('INSERT INTO trade_import_docs (import_id, doc_type, reference, received) VALUES ($1,$2,$3,$4) ON CONFLICT (import_id, doc_type) DO UPDATE SET reference = $3, received = $4', [id, i.docType, i.reference ?? null, i.received]);
    await this.audit.record({ entity: 'trade_import', entityId: id, action: 'document', after: i, companyId, actor: who(user) });
    return this.get(companyId, id);
  }
  /** Files the customs entry: freezes each line's duty rate from the tariff schedule and computes the duty. */
  async file(companyId: string, user: AuthUser, id: string, i: { entryNo?: string }) {
    await this.tx(async (c) => {
      const h = await this.head(companyId, id, c, true);
      if (h.status !== 'draft') throw new ConflictException('Only a draft file can be filed');
      const tariffs: Tariff[] = (await this.q('SELECT hts_code, origin_country, duty_rate::text AS rate, valid_from::text AS vf, valid_to::text AS vt FROM trade_tariffs WHERE company_id = $1', [companyId], c)).map((t) => ({ htsCode: t.hts_code as string, originCountry: t.origin_country as string | null, dutyRate: t.rate as string, validFrom: t.vf as string, validTo: t.vt as string | null }));
      const lines = await this.q('SELECT id, hts_code, value_base::text AS value FROM trade_import_lines WHERE import_id = $1', [id], c);
      const missing = lines.filter((l) => !pickTariff(tariffs, l.hts_code as string, h.origin_country as string, today()));
      if (missing.length) throw new BadRequestException(`No tariff for HTS ${[...new Set(missing.map((l) => l.hts_code as string))].join(', ')}`);
      for (const l of lines) { const t = pickTariff(tariffs, l.hts_code as string, h.origin_country as string, today())!; await this.q('UPDATE trade_import_lines SET duty_rate = $2, duty = $3 WHERE id = $1', [l.id, t.dutyRate, dutyOf(l.value as string, t.dutyRate)], c); }
      await this.q(`UPDATE trade_imports SET status = 'filed', entry_no = COALESCE($2, entry_no) WHERE id = $1`, [id, i.entryNo ?? null], c);
      await this.audit.record({ entity: 'trade_import', entityId: id, action: 'file', after: i, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }
  /** Customs release: needs the required documents. */
  async clear(companyId: string, user: AuthUser, id: string) {
    await this.tx(async (c) => {
      const h = await this.head(companyId, id, c, true);
      if (h.status !== 'filed') throw new ConflictException('File the customs entry first');
      const miss = missingDocs((await this.q('SELECT doc_type, received FROM trade_import_docs WHERE import_id = $1', [id], c)).map((d) => ({ docType: d.doc_type as string, received: d.received as boolean })));
      if (miss.length) throw new ConflictException(`Missing documents: ${miss.join(', ')}`);
      await this.q(`UPDATE trade_imports SET status = 'cleared' WHERE id = $1`, [id], c);
      await this.audit.record({ entity: 'trade_import', entityId: id, action: 'clear', after: {}, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }
  /** Capitalises duties, fees and buyer-borne charges into the received goods through the inventory landed-cost engine. */
  async land(companyId: string, user: AuthUser, id: string, i: { moveIds: string[]; date?: string }) {
    const g = await this.get(companyId, id);
    if (g.status !== 'cleared') throw new ConflictException('Only a cleared file can be landed');
    const sellerDuty = sellerPaysDuty(g.incoterm as string);
    const charges: { description: string; amount: string }[] = [];
    if (!sellerDuty) { if (D(g.landed.duty).gt(0)) charges.push({ description: `Duty ${g.number}`, amount: g.landed.duty }); if (D(g.landed.mpf).gt(0)) charges.push({ description: `MPF ${g.number}`, amount: g.landed.mpf }); if (D(g.landed.hmf).gt(0)) charges.push({ description: `HMF ${g.number}`, amount: g.landed.hmf }); }
    for (const x of g.costs) if (x.borne_by === 'buyer') charges.push({ description: `${x.kind as string}: ${x.description as string}`, amount: x.amount as string });
    if (!charges.length) throw new ConflictException('Nothing to capitalise: the seller bears every cost');
    const lc = await this.valuation.createLandedCost(companyId, user, { date: i.date ?? today(), memo: `Import ${g.number as string}`, basis: 'value', charges, moveIds: i.moveIds }) as { id: string };
    await this.q(`UPDATE trade_imports SET status = 'landed', landed_cost_id = $2 WHERE id = $1 AND company_id = $3`, [id, lc.id, companyId]);
    await this.audit.record({ entity: 'trade_import', entityId: id, action: 'land', after: { landedCostId: lc.id, charges: charges.length }, companyId, actor: who(user) });
    return this.get(companyId, id);
  }
  async cancel(companyId: string, user: AuthUser, id: string) {
    const h = await this.head(companyId, id);
    if (!['draft', 'filed'].includes(h.status as string)) throw new ConflictException('Only a draft or filed file can be cancelled');
    await this.q(`UPDATE trade_imports SET status = 'cancelled' WHERE id = $1`, [id]);
    await this.audit.record({ entity: 'trade_import', entityId: id, action: 'cancel', after: {}, companyId, actor: who(user) });
    return this.get(companyId, id);
  }
}
