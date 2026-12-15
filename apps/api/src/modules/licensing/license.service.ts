import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';
import { loadConfig } from '../../config';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { parsePublicKey, stateFor, verifyLicense, type LicensePayload, type LicenseState } from './license';

/** Modules that are part of the platform itself and never need a licence entry. */
export const CORE_MODULES = ['iam', 'org', 'locale', 'audit', 'platform', 'workflow', 'licensing'];
/** Limits when no licence is installed: usable for evaluation, business modules locked. */
const EVALUATION = { maxUsers: 25, maxCompanies: 5 };
const CACHE_MS = 15_000;

export interface LicenseStatus {
  state: LicenseState;
  reason?: string;
  customer?: string;
  licenseId?: string;
  modules: string[];
  maxUsers: number;
  maxCompanies: number;
  expiresAt?: string;
  daysLeft?: number;
  usersInUse: number;
  companiesInUse: number;
}

@Injectable()
export class LicenseService {
  private key?: KeyObject | null;
  private cache?: { at: number; payload: LicensePayload | null; reason?: string };
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  private publicKey(): KeyObject | null {
    if (this.key !== undefined) return this.key;
    const c = loadConfig();
    try {
      const raw = c.LICENSE_PUBLIC_KEY ?? (c.LICENSE_PUBLIC_KEY_FILE ? readFileSync(c.LICENSE_PUBLIC_KEY_FILE, 'utf8') : undefined);
      this.key = raw ? parsePublicKey(raw) : null;
    } catch { this.key = null; }
    return this.key;
  }

  /** True when the wall clock is clearly behind the latest time this installation has seen (clock rolled back). */
  private async clockRolledBack(): Promise<boolean> {
    const r = await this.pool.query(
      `INSERT INTO lic_clock (singleton, last_seen) VALUES (true, now())
       ON CONFLICT (singleton) DO UPDATE SET last_seen = GREATEST(lic_clock.last_seen, now())
       RETURNING last_seen, (SELECT last_seen FROM lic_clock) AS before`);
    const row = r.rows[0];
    return row.before !== null && new Date(row.before).getTime() - Date.now() > 24 * 3600_000;
  }

  private async load(force = false): Promise<{ payload: LicensePayload | null; reason?: string }> {
    if (!force && this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache;
    const row = (await this.pool.query('SELECT token FROM lic_license WHERE active')).rows[0];
    let out: { payload: LicensePayload | null; reason?: string } = { payload: null };
    if (row) {
      const key = this.publicKey();
      if (!key) out = { payload: null, reason: 'no vendor public key is configured (LICENSE_PUBLIC_KEY)' };
      else {
        const v = verifyLicense(row.token, key);
        out = v.ok ? { payload: v.payload } : { payload: null, reason: v.reason };
      }
    }
    this.cache = { at: Date.now(), ...out };
    return this.cache;
  }

  async status(): Promise<LicenseStatus> {
    const { payload, reason } = await this.load();
    const usersInUse = (await this.pool.query("SELECT count(*)::int AS n FROM iam_users WHERE status = 'active' AND deleted_at IS NULL")).rows[0].n;
    const companiesInUse = (await this.pool.query("SELECT count(*)::int AS n FROM org_companies WHERE status = 'active' AND deleted_at IS NULL")).rows[0].n;
    if (!payload) {
      return { state: reason ? 'invalid' : 'evaluation', reason, modules: [], ...EVALUATION, usersInUse, companiesInUse };
    }
    const rolledBack = await this.clockRolledBack();
    const today = new Date().toISOString().slice(0, 10);
    const state: LicenseState = rolledBack ? 'invalid' : stateFor(payload, today);
    const days = Math.ceil((Date.parse(`${payload.expiresAt}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    return {
      state, reason: rolledBack ? 'system clock is behind the last time recorded by this installation' : undefined,
      customer: payload.customer, licenseId: payload.id,
      modules: state === 'valid' || state === 'grace' ? payload.modules : [],
      maxUsers: payload.maxUsers, maxCompanies: payload.maxCompanies, expiresAt: payload.expiresAt, daysLeft: days, usersInUse, companiesInUse,
    };
  }

  async isModuleAllowed(module: string): Promise<boolean> {
    if (CORE_MODULES.includes(module)) return true;
    return (await this.status()).modules.includes(module);
  }

  async assertModule(module: string) {
    if (!(await this.isModuleAllowed(module))) throw new ForbiddenException(`The "${module}" module is not included in this installation's licence`);
  }

  /** Called before an active user is added; a hard cap on named users. */
  async assertUserCapacity(adding = 1) {
    const s = await this.status();
    if (s.state === 'invalid' || s.state === 'expired') throw new ForbiddenException(`Licence ${s.state}: user changes are blocked until a valid licence is installed`);
    if (s.usersInUse + adding > s.maxUsers) throw new ConflictException(`User limit reached (${s.maxUsers}). Upgrade the licence or disable unused users`);
  }

  async assertCompanyCapacity() {
    const s = await this.status();
    if (s.state === 'invalid' || s.state === 'expired') throw new ForbiddenException(`Licence ${s.state}: company changes are blocked until a valid licence is installed`);
    if (s.companiesInUse + 1 > s.maxCompanies) throw new ConflictException(`Company limit reached (${s.maxCompanies}). Upgrade the licence`);
  }

  async install(token: string, userId: string): Promise<LicenseStatus> {
    const key = this.publicKey();
    if (!key) throw new BadRequestException('This installation has no vendor public key configured, so licences cannot be verified');
    const v = verifyLicense(token, key);
    if (!v.ok) throw new BadRequestException(`Licence rejected: ${v.reason}`);
    const today = new Date().toISOString().slice(0, 10);
    if (stateFor(v.payload, today) === 'expired') throw new BadRequestException('Licence rejected: it has already expired');
    const used = await this.status();
    if (used.usersInUse > v.payload.maxUsers) throw new ConflictException(`Licence allows ${v.payload.maxUsers} users but ${used.usersInUse} are active; disable some first`);
    if (used.companiesInUse > v.payload.maxCompanies) throw new ConflictException(`Licence allows ${v.payload.maxCompanies} companies but ${used.companiesInUse} are active`);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('UPDATE lic_license SET active = false WHERE active');
      await c.query('INSERT INTO lic_license (id, token, license_id, customer, installed_by) VALUES ($1,$2,$3,$4,$5)', [uuidv7(), token.trim(), v.payload.id, v.payload.customer, userId]);
      await this.audit.record({ entity: 'license', entityId: v.payload.id, action: 'install', after: { customer: v.payload.customer, modules: v.payload.modules, expiresAt: v.payload.expiresAt } }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    this.cache = undefined;
    return this.status();
  }
}
