import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { canMove, onTime, quote, type Rate } from './tms-rules';

type Row = Record<string, unknown>;
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class TmsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }
  private async number(companyId: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'TMS_SHIPMENT', today(), c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'TMS_SHIPMENT', format: 'SH-{N:5}', reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'TMS_SHIPMENT', today(), c);
    }
  }
  private dup(e: unknown, what: string): never { if ((e as { code?: string }).code === '23505') throw new ConflictException(`${what} code already exists`); throw e; }

  carriers(companyId: string) { return this.q('SELECT id, code, name, mode, tracking_url, active FROM tms_carriers WHERE company_id = $1 ORDER BY code', [companyId]); }
  async addCarrier(companyId: string, user: AuthUser, i: { code: string; name: string; mode?: string; trackingUrl?: string | null; active?: boolean }) {
    const id = uuidv7();
    try { await this.q('INSERT INTO tms_carriers (id, company_id, code, name, mode, tracking_url, active) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, i.code, i.name, i.mode ?? 'road', i.trackingUrl ?? null, i.active ?? true]); } catch (e) { this.dup(e, 'Carrier'); }
    await this.audit.record({ entity: 'tms_carrier', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return (await this.carriers(companyId)).find((c) => c.id === id)!;
  }
  routes(companyId: string) { return this.q('SELECT id, code, name, origin, destination, distance_km::text AS distance_km, transit_days FROM tms_routes WHERE company_id = $1 ORDER BY code', [companyId]); }
  async addRoute(companyId: string, user: AuthUser, i: { code: string; name: string; origin: string; destination: string; distanceKm?: string; transitDays?: number }) {
    const id = uuidv7();
    try { await this.q('INSERT INTO tms_routes (id, company_id, code, name, origin, destination, distance_km, transit_days) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.code, i.name, i.origin, i.destination, i.distanceKm ?? '0', i.transitDays ?? 1]); } catch (e) { this.dup(e, 'Route'); }
    await this.audit.record({ entity: 'tms_route', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return (await this.routes(companyId)).find((r) => r.id === id)!;
  }
  rates(companyId: string) { return this.q(`SELECT r.id, r.carrier_id, c.code AS carrier_code, r.route_id, o.code AS route_code, r.basis, r.rate::text AS rate, r.min_charge::text AS min_charge, r.valid_from::text AS valid_from, r.valid_to::text AS valid_to FROM tms_rates r JOIN tms_carriers c ON c.id = r.carrier_id LEFT JOIN tms_routes o ON o.id = r.route_id WHERE r.company_id = $1 ORDER BY c.code, r.valid_from DESC`, [companyId]); }
  async addRate(companyId: string, user: AuthUser, i: { carrierId: string; routeId?: string | null; basis: string; rate: string; minCharge?: string; validFrom: string; validTo?: string | null }) {
    await this.carrier(companyId, i.carrierId);
    if (i.routeId) await this.route(companyId, i.routeId);
    if (i.validTo && i.validTo < i.validFrom) throw new BadRequestException('validTo is before validFrom');
    const id = uuidv7();
    await this.q('INSERT INTO tms_rates (id, company_id, carrier_id, route_id, basis, rate, min_charge, valid_from, valid_to) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, i.carrierId, i.routeId ?? null, i.basis, i.rate, i.minCharge ?? '0', i.validFrom, i.validTo ?? null]);
    await this.audit.record({ entity: 'tms_rate', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return (await this.rates(companyId)).find((r) => r.id === id)!;
  }
  private async carrier(companyId: string, id: string, c?: PoolClient) { const r = (await this.q('SELECT id, active FROM tms_carriers WHERE id = $1 AND company_id = $2', [id, companyId], c))[0]; if (!r) throw new BadRequestException('Unknown carrier'); return r; }
  private async route(companyId: string, id: string, c?: PoolClient) { const r = (await this.q('SELECT id, distance_km::text AS km, transit_days FROM tms_routes WHERE id = $1 AND company_id = $2', [id, companyId], c))[0]; if (!r) throw new BadRequestException('Unknown route'); return r; }

  /** Freight quote across carriers for a route and weight, cheapest first. */
  async quote(companyId: string, routeId: string, weightKg: string, on?: string) {
    const route = await this.route(companyId, routeId);
    const rates: Rate[] = (await this.rates(companyId)).map((r) => ({ id: r.id as string, carrierId: r.carrier_id as string, routeId: r.route_id as string | null, basis: r.basis as Rate['basis'], rate: r.rate as string, minCharge: r.min_charge as string, validFrom: r.valid_from as string, validTo: r.valid_to as string | null }));
    const names = new Map((await this.carriers(companyId)).filter((c) => c.active).map((c) => [c.id as string, c.code as string]));
    return quote(rates.filter((r) => names.has(r.carrierId)), routeId, weightKg, route.km as string, on ?? today()).map((q) => ({ ...q, carrierCode: names.get(q.carrierId) }));
  }

  shipments(companyId: string, status?: string) {
    return this.q(`SELECT s.id, s.number, s.status, s.tracking_no, s.weight_kg::text AS weight_kg, s.planned_date::text AS planned_date, s.delivered_date::text AS delivered_date, s.freight_estimated::text AS freight_estimated, s.freight_actual::text AS freight_actual,
        c.code AS carrier_code, c.tracking_url, r.code AS route_code, d.number AS delivery_number FROM tms_shipments s JOIN tms_carriers c ON c.id = s.carrier_id LEFT JOIN tms_routes r ON r.id = s.route_id LEFT JOIN sales_deliveries d ON d.id = s.delivery_id
        WHERE s.company_id = $1 AND ($2::text IS NULL OR s.status = $2) ORDER BY s.created_at DESC LIMIT 1000`, [companyId, status ?? null]);
  }
  async shipment(companyId: string, id: string) {
    const s = (await this.shipments(companyId)).find((x) => x.id === id);
    if (!s) throw new NotFoundException('Shipment not found');
    const events = await this.q('SELECT seq::text AS seq, status, location, note, occurred_at FROM tms_shipment_events WHERE shipment_id = $1 ORDER BY seq', [id]);
    return { ...s, events };
  }
  /** Creates a shipment (optionally from a sales delivery) and estimates freight from the best rate of the chosen carrier. */
  async createShipment(companyId: string, user: AuthUser, i: { carrierId: string; routeId?: string | null; deliveryId?: string | null; weightKg?: string; plannedDate: string; trackingNo?: string | null }) {
    const car = await this.carrier(companyId, i.carrierId); if (!car.active) throw new ConflictException('The carrier is inactive');
    if (i.deliveryId) {
      if (!(await this.q('SELECT 1 FROM sales_deliveries WHERE id = $1 AND company_id = $2', [i.deliveryId, companyId]))[0]) throw new BadRequestException('Unknown delivery');
      if ((await this.q(`SELECT 1 FROM tms_shipments WHERE delivery_id = $1 AND status <> 'cancelled'`, [i.deliveryId]))[0]) throw new ConflictException('This delivery already has a shipment');
    }
    const est = i.routeId ? (await this.quote(companyId, i.routeId, i.weightKg ?? '0', i.plannedDate)).find((x) => x.carrierId === i.carrierId)?.amount ?? null : null;
    const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, c);
      await this.q('INSERT INTO tms_shipments (id, company_id, number, delivery_id, carrier_id, route_id, tracking_no, weight_kg, planned_date, freight_estimated, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, companyId, no, i.deliveryId ?? null, i.carrierId, i.routeId ?? null, i.trackingNo ?? null, i.weightKg ?? '0', i.plannedDate, est, user.id], c);
      await this.q(`INSERT INTO tms_shipment_events (shipment_id, company_id, status, note, created_by) VALUES ($1,$2,'planned','Shipment created',$3)`, [id, companyId, user.id], c);
      if (i.deliveryId && i.trackingNo) await this.q('UPDATE sales_deliveries SET tracking_no = COALESCE(tracking_no, $2) WHERE id = $1', [i.deliveryId, i.trackingNo], c);
      await this.audit.record({ entity: 'tms_shipment', entityId: id, action: 'create', after: { number: no, ...i, freightEstimated: est }, companyId, actor: who(user) }, c);
    });
    return this.shipment(companyId, id);
  }
  /** Tracking event; moves the shipment along its lifecycle. */
  async track(companyId: string, user: AuthUser, id: string, i: { status: 'in_transit' | 'delivered' | 'exception'; location?: string; note?: string; date?: string }) {
    await this.tx(async (c) => {
      const s = (await this.q('SELECT status FROM tms_shipments WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId], c))[0];
      if (!s) throw new NotFoundException('Shipment not found');
      if (!canMove(s.status as string, i.status)) throw new ConflictException(`Cannot go from ${s.status as string} to ${i.status}`);
      await this.q('INSERT INTO tms_shipment_events (shipment_id, company_id, status, location, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, i.status, i.location ?? null, i.note ?? null, user.id], c);
      await this.q('UPDATE tms_shipments SET status = $2, delivered_date = CASE WHEN $2 = \'delivered\' THEN $3::date ELSE delivered_date END WHERE id = $1', [id, i.status, i.date ?? today()], c);
      await this.audit.record({ entity: 'tms_shipment', entityId: id, action: i.status, after: i, companyId, actor: who(user) }, c);
    });
    return this.shipment(companyId, id);
  }
  async cancel(companyId: string, user: AuthUser, id: string) {
    await this.tx(async (c) => {
      const s = (await this.q('SELECT status FROM tms_shipments WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId], c))[0];
      if (!s) throw new NotFoundException('Shipment not found');
      if (!canMove(s.status as string, 'cancelled')) throw new ConflictException('A shipment in transit or delivered cannot be cancelled');
      await this.q(`UPDATE tms_shipments SET status = 'cancelled' WHERE id = $1`, [id], c);
      await this.q(`INSERT INTO tms_shipment_events (shipment_id, company_id, status, created_by) VALUES ($1,$2,'cancelled',$3)`, [id, companyId, user.id], c);
      await this.audit.record({ entity: 'tms_shipment', entityId: id, action: 'cancel', after: {}, companyId, actor: who(user) }, c);
    });
    return this.shipment(companyId, id);
  }
  /** Records the carrier's invoiced freight; compared with the estimate in the report. */
  async setFreight(companyId: string, user: AuthUser, id: string, amount: string) {
    const r = await this.q(`UPDATE tms_shipments SET freight_actual = $3 WHERE id = $1 AND company_id = $2 AND status <> 'cancelled' RETURNING id`, [id, companyId, amount]);
    if (!r[0]) throw new NotFoundException('Shipment not found or cancelled');
    await this.audit.record({ entity: 'tms_shipment', entityId: id, action: 'freight', after: { amount }, companyId, actor: who(user) });
    return this.shipment(companyId, id);
  }

  /** Carrier scorecard: shipments, on-time delivery rate and freight actual vs estimate. */
  async report(companyId: string) {
    const rows = await this.q(`SELECT c.code AS carrier_code, s.status, s.planned_date::text AS planned, s.delivered_date::text AS delivered, COALESCE(r.transit_days, 0) AS transit, s.freight_estimated, s.freight_actual FROM tms_shipments s JOIN tms_carriers c ON c.id = s.carrier_id LEFT JOIN tms_routes r ON r.id = s.route_id WHERE s.company_id = $1 AND s.status <> 'cancelled'`, [companyId]);
    const by = new Map<string, { shipments: number; delivered: number; onTime: number; estimated: Decimal; actual: Decimal }>();
    for (const r of rows) {
      const k = r.carrier_code as string; const a = by.get(k) ?? { shipments: 0, delivered: 0, onTime: 0, estimated: new Decimal(0), actual: new Decimal(0) };
      a.shipments++;
      if (r.status === 'delivered' && r.delivered) { a.delivered++; if (onTime(r.planned as string, r.transit as number, r.delivered as string)) a.onTime++; }
      if (r.freight_actual !== null) { a.actual = a.actual.plus(r.freight_actual as string); a.estimated = a.estimated.plus((r.freight_estimated as string | null) ?? 0); }
      by.set(k, a);
    }
    return [...by.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([carrier, a]) => ({ carrier, shipments: a.shipments, delivered: a.delivered, onTimeRate: a.delivered ? new Decimal(a.onTime).div(a.delivered).times(100).toFixed(1) : null, freightEstimated: a.estimated.toFixed(4), freightActual: a.actual.toFixed(4), freightVariance: a.actual.minus(a.estimated).toFixed(4) }));
  }
}
