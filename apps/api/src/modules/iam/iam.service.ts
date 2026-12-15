import { ConflictException, Inject, Injectable, NotFoundException, UnauthorizedException, BadRequestException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { loadConfig } from '../../config';
import { PG_POOL } from '../../db/db.module';
import { LicenseService } from '../licensing/license.service';
import { AuditService } from '../audit/audit.service';
import { DUMMY_HASH, hashPassword, passwordPolicyIssues, verifyPassword } from './passwords';
import { decryptSecret, encryptSecret } from './crypto-secrets';
import { hashRefreshToken, newRefreshToken, signAccessToken, verifyAccessToken } from './tokens';
import { generateTotpSecret, hashRecoveryCode, newRecoveryCodes, otpauthUri, verifyTotp } from './totp';

export interface AuthUser { id: string; email: string; fullName: string; permissions: Set<string>; companyAccess: 'all' | string[]; twoFactorEnabled: boolean }
export interface RoleAssignment { roleId: string; companyId?: string | null }
export interface UserRow { id: string; email: string; full_name: string; status: string; must_change_password: boolean; created_at: Date; version: number }

const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

@Injectable()
export class IamService {
  private readonly config = loadConfig();
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly license: LicenseService) {}

  // ---- authentication -------------------------------------------------------

  async login(email: string, password: string) {
    const { rows } = await this.pool.query(
      'SELECT id, email, password_hash, status, failed_attempts, locked_until, totp_enabled FROM iam_users WHERE lower(email) = lower($1) AND deleted_at IS NULL',
      [email],
    );
    const u = rows[0];
    const generic = new UnauthorizedException('Invalid credentials');
    if (!u) {
      await verifyPassword(password, await DUMMY_HASH);
      await this.audit.record({ entity: 'user', action: 'login_failed', after: { email }, actor: null });
      throw generic;
    }
    if (u.locked_until && u.locked_until > new Date()) {
      await this.audit.record({ entity: 'user', entityId: u.id, action: 'login_blocked', after: { email: u.email }, actor: null });
      throw new UnauthorizedException('Account temporarily locked');
    }
    // Accounts without a local password (SSO/LDAP only) can never sign in here; still spend the hashing time.
    const ok = u.password_hash ? await verifyPassword(password, u.password_hash) : (await verifyPassword(password, await DUMMY_HASH), false);
    if (!ok || u.status !== 'active') {
      await this.audit.record({ entity: 'user', entityId: u.id, action: 'login_failed', after: { email: u.email }, actor: null });
      if (!ok) {
        await this.pool.query(
          `UPDATE iam_users SET failed_attempts = failed_attempts + 1,
             locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
           WHERE id = $1`,
          [u.id, MAX_FAILURES, LOCK_MINUTES],
        );
      }
      throw generic;
    }
    if (u.totp_enabled) {
      // Password was right; the session is only issued after the second factor.
      return { mfaRequired: true as const, mfaToken: signAccessToken(u.id, this.config.JWT_SECRET, 300, Date.now(), 'mfa') };
    }
    return this.completeLogin(u.id, u.email, 'password');
  }

  /** Resets the failure counter, audits and issues tokens. Shared by every sign-in method. */
  async completeLogin(userId: string, email: string, method: string) {
    await this.pool.query('UPDATE iam_users SET failed_attempts = 0, locked_until = NULL WHERE id = $1', [userId]);
    await this.audit.record({ entity: 'user', entityId: userId, action: 'login', after: { method }, actor: { id: userId, email } });
    return this.issueTokens(userId);
  }

  private async registerFailure(userId: string, email: string, why: string) {
    await this.pool.query(
      `UPDATE iam_users SET failed_attempts = failed_attempts + 1,
         locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END WHERE id = $1`,
      [userId, MAX_FAILURES, LOCK_MINUTES],
    );
    await this.audit.record({ entity: 'user', entityId: userId, action: 'login_failed', after: { email, reason: why }, actor: null });
  }

  /** Second step of a password login for users with two-factor enabled. Accepts a TOTP code or a single-use recovery code. */
  async loginMfa(mfaToken: string, input: { code?: string; recoveryCode?: string }) {
    const bad = new UnauthorizedException('Invalid or expired verification');
    const claims = verifyAccessToken(mfaToken, this.config.JWT_SECRET, Date.now(), 'mfa');
    if (!claims) throw bad;
    const { rows } = await this.pool.query(
      "SELECT id, email, status, locked_until, totp_enabled, totp_secret_enc, totp_last_step, totp_recovery_hashes FROM iam_users WHERE id = $1 AND deleted_at IS NULL",
      [claims.sub],
    );
    const u = rows[0];
    if (!u || u.status !== 'active' || !u.totp_enabled || !u.totp_secret_enc) throw bad;
    if (u.locked_until && u.locked_until > new Date()) throw new UnauthorizedException('Account temporarily locked');

    let ok = false;
    if (input.code) {
      const step = verifyTotp(decryptSecret(u.totp_secret_enc), input.code);
      // A step can be used once: replaying the same code (even within its window) fails.
      if (step !== null && (u.totp_last_step === null || step > Number(u.totp_last_step))) {
        const r = await this.pool.query('UPDATE iam_users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)', [u.id, step]);
        ok = (r.rowCount ?? 0) > 0;
      }
    } else if (input.recoveryCode) {
      const h = hashRecoveryCode(input.recoveryCode);
      const r = await this.pool.query('UPDATE iam_users SET totp_recovery_hashes = array_remove(totp_recovery_hashes, $2) WHERE id = $1 AND $2 = ANY(totp_recovery_hashes)', [u.id, h]);
      ok = (r.rowCount ?? 0) > 0;
      if (ok) await this.audit.record({ entity: 'user', entityId: u.id, action: 'recovery_code_used', actor: { id: u.id, email: u.email } });
    }
    if (!ok) {
      await this.registerFailure(u.id, u.email, 'mfa');
      throw bad;
    }
    return this.completeLogin(u.id, u.email, input.code ? 'password+totp' : 'password+recovery');
  }

  // ---- two-factor management --------------------------------------------------------

  /** Step 1: create a pending secret. Nothing is enforced until `enableTotp` proves the user can generate codes. */
  async beginTotpSetup(user: AuthUser) {
    if (user.twoFactorEnabled) throw new ConflictException('Two-factor authentication is already enabled');
    const secret = generateTotpSecret();
    await this.pool.query('UPDATE iam_users SET totp_secret_enc = $2, totp_last_step = NULL WHERE id = $1', [user.id, encryptSecret(secret)]);
    return { secret, otpauthUri: otpauthUri('xERP', user.email, secret) };
  }

  async enableTotp(user: AuthUser, code: string) {
    const { rows } = await this.pool.query('SELECT totp_secret_enc, totp_enabled FROM iam_users WHERE id = $1', [user.id]);
    const row = rows[0];
    if (!row?.totp_secret_enc) throw new BadRequestException('Start setup first');
    if (row.totp_enabled) throw new ConflictException('Two-factor authentication is already enabled');
    const step = verifyTotp(decryptSecret(row.totp_secret_enc), code);
    if (step === null) throw new BadRequestException('Invalid code');
    const { codes, hashes } = newRecoveryCodes();
    await this.pool.query('UPDATE iam_users SET totp_enabled = true, totp_last_step = $2, totp_recovery_hashes = $3 WHERE id = $1', [user.id, step, hashes]);
    await this.audit.record({ entity: 'user', entityId: user.id, action: 'enable_2fa' });
    return { recoveryCodes: codes };
  }

  /** Disabling requires proof: the current password (when the account has one) plus a valid TOTP or recovery code. */
  async disableTotp(user: AuthUser, input: { password?: string; code?: string; recoveryCode?: string }) {
    const { rows } = await this.pool.query('SELECT password_hash, totp_secret_enc, totp_enabled, totp_last_step, totp_recovery_hashes FROM iam_users WHERE id = $1', [user.id]);
    const u = rows[0];
    if (!u?.totp_enabled) throw new BadRequestException('Two-factor authentication is not enabled');
    if (u.password_hash && !(input.password && (await verifyPassword(input.password, u.password_hash)))) throw new UnauthorizedException('Invalid credentials');
    let ok = false;
    if (input.code) {
      const step = verifyTotp(decryptSecret(u.totp_secret_enc), input.code);
      ok = step !== null && (u.totp_last_step === null || step > Number(u.totp_last_step));
    } else if (input.recoveryCode) {
      ok = (u.totp_recovery_hashes as string[]).includes(hashRecoveryCode(input.recoveryCode));
    }
    if (!ok) throw new UnauthorizedException('Invalid verification code');
    await this.pool.query("UPDATE iam_users SET totp_enabled = false, totp_secret_enc = NULL, totp_last_step = NULL, totp_recovery_hashes = '{}' WHERE id = $1", [user.id]);
    await this.audit.record({ entity: 'user', entityId: user.id, action: 'disable_2fa' });
  }

  /** Administrator help for a user who lost both their device and recovery codes. */
  async adminResetTotp(userId: string) {
    const r = await this.pool.query("UPDATE iam_users SET totp_enabled = false, totp_secret_enc = NULL, totp_last_step = NULL, totp_recovery_hashes = '{}' WHERE id = $1 AND deleted_at IS NULL", [userId]);
    if (!r.rowCount) throw new NotFoundException('User not found');
    await this.pool.query('UPDATE iam_refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    await this.audit.record({ entity: 'user', entityId: userId, action: 'reset_2fa' });
  }

  async refresh(refreshToken: string) {
    const hash = hashRefreshToken(refreshToken);
    const { rows } = await this.pool.query('SELECT id, user_id, expires_at, revoked_at FROM iam_refresh_tokens WHERE token_hash = $1', [hash]);
    const t = rows[0];
    if (!t) throw new UnauthorizedException('Invalid refresh token');
    if (t.revoked_at) {
      // A rotated token was presented again: assume theft and end every session of this user.
      await this.pool.query('UPDATE iam_refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [t.user_id]);
      throw new UnauthorizedException('Invalid refresh token');
    }
    if (t.expires_at <= new Date()) throw new UnauthorizedException('Refresh token expired');
    const user = await this.pool.query("SELECT 1 FROM iam_users WHERE id = $1 AND status = 'active' AND deleted_at IS NULL", [t.user_id]);
    if (!user.rowCount) throw new UnauthorizedException('Invalid refresh token');
    await this.pool.query('UPDATE iam_refresh_tokens SET revoked_at = now() WHERE id = $1', [t.id]);
    return this.issueTokens(t.user_id);
  }

  async logout(refreshToken: string) {
    await this.pool.query('UPDATE iam_refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [hashRefreshToken(refreshToken)]);
  }

  async issueTokens(userId: string) {
    const c = this.config;
    const rt = newRefreshToken();
    await this.pool.query(
      'INSERT INTO iam_refresh_tokens (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))',
      [uuidv7(), userId, rt.hash, c.REFRESH_TOKEN_TTL_DAYS],
    );
    return {
      accessToken: signAccessToken(userId, c.JWT_SECRET, c.ACCESS_TOKEN_TTL_SECONDS),
      refreshToken: rt.token,
      expiresIn: c.ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  /**
   * Loads an active user with the union of permissions of the roles that apply:
   * instance-wide assignments always, company-scoped ones only for the active company.
   */
  async loadAuthUser(userId: string, companyId?: string): Promise<AuthUser | null> {
    const u = await this.pool.query("SELECT id, email, full_name, totp_enabled FROM iam_users WHERE id = $1 AND status = 'active' AND deleted_at IS NULL", [userId]);
    if (!u.rowCount) return null;
    const p = await this.pool.query(
      `SELECT DISTINCT rp.permission FROM iam_user_roles ur JOIN iam_role_permissions rp ON rp.role_id = ur.role_id
       WHERE ur.user_id = $1 AND (ur.company_id IS NULL OR ur.company_id = $2::uuid)`,
      [userId, companyId ?? null],
    );
    const a = await this.pool.query('SELECT company_id FROM iam_user_roles WHERE user_id = $1', [userId]);
    const companyAccess: 'all' | string[] = a.rows.some((r) => r.company_id === null) ? 'all' : [...new Set<string>(a.rows.map((r) => r.company_id as string))];
    return { id: u.rows[0].id, email: u.rows[0].email, fullName: u.rows[0].full_name, permissions: new Set(p.rows.map((r) => r.permission as string)), companyAccess, twoFactorEnabled: u.rows[0].totp_enabled };
  }

  /** True when the user may operate in the company (assignment exists) and the company is active. */
  async canAccessCompany(user: AuthUser, companyId: string): Promise<boolean> {
    if (user.companyAccess !== 'all' && !user.companyAccess.includes(companyId)) return false;
    const c = await this.pool.query("SELECT 1 FROM org_companies WHERE id = $1 AND status = 'active' AND deleted_at IS NULL", [companyId]);
    return !!c.rowCount;
  }

  // ---- users ----------------------------------------------------------------

  private assertPolicy(pw: string) {
    const issues = passwordPolicyIssues(pw);
    if (issues.length) throw new BadRequestException(`Password must contain: ${issues.join(', ')}`);
  }

  async listUsers(): Promise<UserRow[]> {
    return (await this.pool.query('SELECT id, email, full_name, status, must_change_password, created_at, version FROM iam_users WHERE deleted_at IS NULL ORDER BY created_at')).rows;
  }

  async getUser(id: string) {
    const u = await this.pool.query('SELECT id, email, full_name, status, must_change_password, created_at, version FROM iam_users WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (!u.rowCount) throw new NotFoundException('User not found');
    const r = await this.pool.query('SELECT r.id, r.code, r.name, ur.company_id FROM iam_user_roles ur JOIN iam_roles r ON r.id = ur.role_id WHERE ur.user_id = $1 ORDER BY r.code, ur.company_id NULLS FIRST', [id]);
    return { ...u.rows[0], roles: r.rows.map((x) => ({ id: x.id, code: x.code, name: x.name, companyId: x.company_id as string | null })) };
  }

  async createUser(input: { email: string; fullName: string; password: string; mustChangePassword?: boolean }) {
    this.assertPolicy(input.password);
    await this.license.assertUserCapacity();
    const id = uuidv7();
    try {
      await this.pool.query(
        'INSERT INTO iam_users (id, email, full_name, password_hash, must_change_password) VALUES ($1, $2, $3, $4, $5)',
        [id, input.email.trim(), input.fullName, await hashPassword(input.password), input.mustChangePassword ?? true],
      );
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('Email already in use');
      throw e;
    }
    const created = await this.getUser(id);
    await this.audit.record({ entity: 'user', entityId: id, action: 'create', after: created });
    return created;
  }

  /** Account for a person who signs in through an external provider: no local password. */
  async createExternalUser(email: string, fullName: string) {
    await this.license.assertUserCapacity();
    const id = uuidv7();
    try {
      await this.pool.query('INSERT INTO iam_users (id, email, full_name, password_hash, must_change_password) VALUES ($1, $2, $3, NULL, false)', [id, email.trim(), fullName]);
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('Email already in use');
      throw e;
    }
    const created = await this.getUser(id);
    await this.audit.record({ entity: 'user', entityId: id, action: 'create', after: { ...created, source: 'external' } });
    return created;
  }

  async findUserByEmail(email: string): Promise<{ id: string; email: string; status: string } | null> {
    const r = await this.pool.query('SELECT id, email, status FROM iam_users WHERE lower(email) = lower($1) AND deleted_at IS NULL', [email]);
    return r.rows[0] ?? null;
  }

  async updateUser(id: string, patch: { fullName?: string; status?: 'active' | 'disabled'; version: number }) {
    const before = await this.getUser(id);
    if (patch.status === 'active' && before.status !== 'active') await this.license.assertUserCapacity();
    const r = await this.pool.query(
      `UPDATE iam_users SET full_name = COALESCE($2, full_name), status = COALESCE($3, status), version = version + 1, updated_at = now()
       WHERE id = $1 AND version = $4 AND deleted_at IS NULL`,
      [id, patch.fullName ?? null, patch.status ?? null, patch.version],
    );
    if (!r.rowCount) {
      const exists = await this.pool.query('SELECT 1 FROM iam_users WHERE id = $1 AND deleted_at IS NULL', [id]);
      if (!exists.rowCount) throw new NotFoundException('User not found');
      throw new ConflictException('The user was modified by someone else; reload and retry');
    }
    if (patch.status === 'disabled') await this.pool.query('UPDATE iam_refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
    const after = await this.getUser(id);
    await this.audit.record({ entity: 'user', entityId: id, action: 'update', before, after });
    return after;
  }

  async resetPassword(id: string, password: string) {
    this.assertPolicy(password);
    const r = await this.pool.query(
      'UPDATE iam_users SET password_hash = $2, must_change_password = true, failed_attempts = 0, locked_until = NULL, version = version + 1, updated_at = now() WHERE id = $1 AND deleted_at IS NULL',
      [id, await hashPassword(password)],
    );
    if (!r.rowCount) throw new NotFoundException('User not found');
    await this.pool.query('UPDATE iam_refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
    await this.audit.record({ entity: 'user', entityId: id, action: 'reset_password' });
  }

  async setUserRoles(id: string, assignments: RoleAssignment[]) {
    const before = await this.getUser(id);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM iam_user_roles WHERE user_id = $1', [id]);
      for (const a of assignments) {
        try {
          await client.query(
            'INSERT INTO iam_user_roles (user_id, role_id, company_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
            [id, a.roleId, a.companyId ?? null],
          );
        } catch (e) {
          if ((e as { code?: string }).code === '23503') throw new BadRequestException('Unknown role or company');
          throw e;
        }
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    const after = await this.getUser(id);
    await this.audit.record({ entity: 'user', entityId: id, action: 'set_roles', before: before.roles, after: after.roles });
    return after;
  }

  // ---- roles ----------------------------------------------------------------

  async listRoles() {
    const roles = (await this.pool.query('SELECT id, code, name, description, is_system FROM iam_roles ORDER BY code')).rows;
    const perms = (await this.pool.query('SELECT role_id, permission FROM iam_role_permissions ORDER BY permission')).rows;
    return roles.map((r) => ({ ...r, permissions: perms.filter((p) => p.role_id === r.id).map((p) => p.permission as string) }));
  }

  async createRole(input: { code: string; name: string; description?: string }) {
    const id = uuidv7();
    try {
      await this.pool.query('INSERT INTO iam_roles (id, code, name, description) VALUES ($1, $2, $3, $4)', [id, input.code, input.name, input.description ?? null]);
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('Role code already exists');
      throw e;
    }
    const role = (await this.listRoles()).find((r) => r.id === id);
    await this.audit.record({ entity: 'role', entityId: id, action: 'create', after: role });
    return role;
  }

  async setRolePermissions(id: string, permissions: string[], valid: string[]) {
    const role = await this.pool.query('SELECT is_system FROM iam_roles WHERE id = $1', [id]);
    if (!role.rowCount) throw new NotFoundException('Role not found');
    const before = (await this.listRoles()).find((r) => r.id === id);
    if (role.rows[0].is_system) throw new ConflictException('System roles cannot be edited');
    const unknown = permissions.filter((p) => !valid.includes(p));
    if (unknown.length) throw new BadRequestException(`Unknown permissions: ${unknown.join(', ')}`);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM iam_role_permissions WHERE role_id = $1', [id]);
      for (const p of new Set(permissions)) await client.query('INSERT INTO iam_role_permissions (role_id, permission) VALUES ($1, $2)', [id, p]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    const after = (await this.listRoles()).find((r) => r.id === id);
    await this.audit.record({ entity: 'role', entityId: id, action: 'set_permissions', before: before?.permissions, after: after?.permissions });
    return after;
  }

  /** Keeps the built-in `admin` role equal to the full permission catalog and creates the first admin if configured. */
  async bootstrap(catalog: string[]) {
    const existing = await this.pool.query("SELECT id FROM iam_roles WHERE code = 'admin'");
    const roleId: string = existing.rows[0]?.id ?? uuidv7();
    if (!existing.rowCount) {
      await this.pool.query("INSERT INTO iam_roles (id, code, name, description, is_system) VALUES ($1, 'admin', 'Administrator', 'Full access to every module', true)", [roleId]);
    }
    await this.pool.query('DELETE FROM iam_role_permissions WHERE role_id = $1', [roleId]);
    for (const p of catalog) await this.pool.query('INSERT INTO iam_role_permissions (role_id, permission) VALUES ($1, $2)', [roleId, p]);

    const { BOOTSTRAP_ADMIN_EMAIL: email, BOOTSTRAP_ADMIN_PASSWORD: password } = this.config;
    const count = await this.pool.query('SELECT count(*)::int AS n FROM iam_users WHERE deleted_at IS NULL');
    if (count.rows[0].n === 0 && email && password) {
      const user = await this.createUser({ email, fullName: 'Administrator', password, mustChangePassword: true });
      await this.setUserRoles(user.id, [{ roleId, companyId: null }]);
    }
  }
}
