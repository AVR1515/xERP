import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { loadConfig } from '../../config';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { IamService, type AuthUser } from '../iam/iam.service';
import { ALL_PERMISSION_CODES } from '../iam/permissions';
import { PlatformService } from '../platform/platform.service';

type Row = Record<string, unknown>;
export const inviteIn = z.object({ kind: z.enum(['customer', 'supplier']), partyId: z.string().uuid(), email: z.string().trim().toLowerCase().email().max(200), fullName: z.string().trim().min(1).max(120) });
export const acceptIn = z.object({ password: z.string().min(1).max(200) });
export const threadIn = z.object({ kind: z.enum(['customer', 'supplier']), subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(5000) });
export const messageIn = z.object({ body: z.string().trim().min(1).max(5000), close: z.boolean().optional() });
export const inboxQ = z.object({ status: z.enum(['open', 'closed']).optional() });
const ROLES = { customer: { code: 'portal_customer', name: 'Customer portal', permissions: ['portal.hub.use', 'sales.portal.use'] }, supplier: { code: 'portal_supplier', name: 'Supplier portal', permissions: ['portal.hub.use', 'proc.portal.use'] } } as const;
const INVITE_DAYS = 7;
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const who = (u: AuthUser) => ({ id: u.id, email: u.email });

@Injectable()
export class PortalService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly iam: IamService, private readonly platform: PlatformService) {}
  private q(sql: string, p: unknown[] = []) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }

  // ---- administration: invitations and accounts ---------------------------------------------------------------------------------
  async invite(companyId: string, user: AuthUser, i: z.infer<typeof inviteIn>) {
    const party = (await this.q(`SELECT legal_name FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND ${i.kind === 'customer' ? 'is_customer' : 'is_supplier'}`, [i.partyId, companyId]))[0]; if (!party) throw new BadRequestException(`The party must be a ${i.kind} of this company`);
    if ((await this.q('SELECT 1 FROM iam_users WHERE lower(email) = $1 AND deleted_at IS NULL', [i.email]))[0]) throw new ConflictException('A user with that email already exists');
    await this.q(`UPDATE portal_invitations SET revoked_at = now() WHERE company_id = $1 AND lower(email) = $2 AND accepted_at IS NULL AND revoked_at IS NULL`, [companyId, i.email]);
    const token = randomBytes(32).toString('base64url'); const id = uuidv7(); const expires = new Date(Date.now() + INVITE_DAYS * 86_400_000);
    await this.q('INSERT INTO portal_invitations (id, company_id, kind, party_id, email, full_name, token_hash, expires_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, i.kind, i.partyId, i.email, i.fullName, sha(token), expires, user.id]);
    const url = `${loadConfig().PUBLIC_URL.replace(/\/$/, '')}/#/portal-invite/${token}`; const co = (await this.q('SELECT name FROM org_companies WHERE id = $1', [companyId]))[0]!.name as string;
    await this.platform.queueEmail(i.email, `${co}: access to your ${i.kind} portal`, `Hello ${i.fullName},\n\n${co} invited you to its ${i.kind} portal for ${party.legal_name as string}.\nSet your password here (valid ${INVITE_DAYS} days):\n${url}\n`);
    await this.audit.record({ entity: 'portal_invitation', entityId: id, action: 'invite', after: { kind: i.kind, partyId: i.partyId, email: i.email }, companyId, actor: who(user) });
    return { id, inviteUrl: url, expiresAt: expires.toISOString() };
  }
  invitations(companyId: string) { return this.q(`SELECT i.id, i.kind, i.email, i.full_name, p.legal_name AS party, i.expires_at, i.accepted_at, i.revoked_at, CASE WHEN i.accepted_at IS NOT NULL THEN 'accepted' WHEN i.revoked_at IS NOT NULL THEN 'revoked' WHEN i.expires_at < now() THEN 'expired' ELSE 'pending' END AS status, i.created_at FROM portal_invitations i JOIN md_parties p ON p.id = i.party_id WHERE i.company_id = $1 ORDER BY i.created_at DESC LIMIT 200`, [companyId]); }
  async revoke(companyId: string, user: AuthUser, id: string) {
    const r = await this.pool.query('UPDATE portal_invitations SET revoked_at = now() WHERE id = $1 AND company_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL', [id, companyId]); if (!r.rowCount) throw new NotFoundException('No pending invitation');
    await this.audit.record({ entity: 'portal_invitation', entityId: id, action: 'revoke', after: {}, companyId, actor: who(user) }); return { revoked: true };
  }
  accounts(companyId: string) { return this.q(`SELECT 'customer' AS kind, pu.user_id, u.email, u.full_name, p.legal_name AS party FROM sales_portal_users pu JOIN iam_users u ON u.id = pu.user_id JOIN md_parties p ON p.id = pu.customer_id WHERE pu.company_id = $1
      UNION ALL SELECT 'supplier', pu.user_id, u.email, u.full_name, p.legal_name FROM proc_portal_users pu JOIN iam_users u ON u.id = pu.user_id JOIN md_parties p ON p.id = pu.vendor_id WHERE pu.company_id = $1 ORDER BY 5, 3`, [companyId]); }
  /** Cuts a portal user's access: removes the link, the company roles and every session. */
  async deactivate(companyId: string, user: AuthUser, userId: string) {
    const n = (await this.pool.query('DELETE FROM sales_portal_users WHERE company_id = $1 AND user_id = $2', [companyId, userId])).rowCount! + (await this.pool.query('DELETE FROM proc_portal_users WHERE company_id = $1 AND user_id = $2', [companyId, userId])).rowCount!;
    if (!n) throw new NotFoundException('Portal account not found'); await this.q('DELETE FROM iam_user_roles WHERE user_id = $1 AND company_id = $2 AND role_id IN (SELECT id FROM iam_roles WHERE code IN (\'portal_customer\', \'portal_supplier\'))', [userId, companyId]);
    await this.q('UPDATE iam_refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]); await this.audit.record({ entity: 'portal_account', entityId: userId, action: 'deactivate', after: {}, companyId, actor: who(user) }); return { deactivated: true };
  }

  // ---- public: accept an invitation ---------------------------------------------------------------------------------------------
  private async pending(token: string) {
    const r = (await this.q(`SELECT i.*, c.name AS company_name, p.legal_name AS party_name FROM portal_invitations i JOIN org_companies c ON c.id = i.company_id JOIN md_parties p ON p.id = i.party_id WHERE i.token_hash = $1`, [sha(token)]))[0];
    if (!r || r.accepted_at || r.revoked_at || new Date(r.expires_at as string).getTime() < Date.now()) throw new NotFoundException('This invitation is not valid any more'); return r;
  }
  async invitationInfo(token: string) { const r = await this.pending(token); return { company: r.company_name, party: r.party_name, kind: r.kind, email: r.email, fullName: r.full_name }; }
  private async ensureRole(kind: 'customer' | 'supplier') {
    const def = ROLES[kind]; const ex = (await this.q('SELECT id FROM iam_roles WHERE code = $1', [def.code]))[0]; if (ex) return ex.id as string;
    const role = await this.iam.createRole({ code: def.code, name: def.name, description: 'Created for portal invitations' }); await this.iam.setRolePermissions(role.id, [...def.permissions], ALL_PERMISSION_CODES); return role.id as string;
  }
  async accept(token: string, password: string) {
    const inv = await this.pending(token); const companyId = inv.company_id as string; const kind = inv.kind as 'customer' | 'supplier';
    const user = await this.iam.createUser({ email: inv.email as string, fullName: inv.full_name as string, password, mustChangePassword: false }); const roleId = await this.ensureRole(kind);
    await this.iam.setUserRoles(user.id, [{ roleId, companyId }]);
    await this.q(kind === 'customer' ? 'INSERT INTO sales_portal_users (company_id, user_id, customer_id, created_by) VALUES ($1,$2,$3,$4)' : 'INSERT INTO proc_portal_users (company_id, user_id, vendor_id, created_by) VALUES ($1,$2,$3,$4)', [companyId, user.id, inv.party_id, inv.created_by]);
    await this.q('UPDATE portal_invitations SET accepted_at = now(), user_id = $2 WHERE id = $1', [inv.id, user.id]);
    await this.audit.record({ entity: 'portal_invitation', entityId: inv.id as string, action: 'accept', after: { userId: user.id, kind }, companyId, actor: { id: user.id, email: inv.email as string } }); return { email: inv.email, company: inv.company_name };
  }

  // ---- portal user --------------------------------------------------------------------------------------------------------------
  private async parties(companyId: string, userId: string) {
    return (await this.q(`SELECT 'customer' AS kind, pu.customer_id AS party_id, p.legal_name FROM sales_portal_users pu JOIN md_parties p ON p.id = pu.customer_id WHERE pu.company_id = $1 AND pu.user_id = $2
      UNION ALL SELECT 'supplier', pu.vendor_id, p.legal_name FROM proc_portal_users pu JOIN md_parties p ON p.id = pu.vendor_id WHERE pu.company_id = $1 AND pu.user_id = $2`, [companyId, userId])) as { kind: 'customer' | 'supplier'; party_id: string; legal_name: string }[];
  }
  /** Which portals the signed-in user can open in this company. */
  async hub(companyId: string, user: AuthUser) {
    const portals = (await this.parties(companyId, user.id)).map((p) => ({ kind: p.kind, party: p.legal_name, route: p.kind === 'customer' ? 'cportal' : 'portal' }));
    if (user.permissions.has('hcm.portal.self')) portals.push({ kind: 'employee' as never, party: user.fullName, route: 'empportal' });
    const unread = (await this.q(`SELECT count(*)::int AS n FROM portal_threads t WHERE t.company_id = $1 AND t.created_by = $2 AND t.last_side = 'staff' AND t.status = 'open'`, [companyId, user.id]))[0]!.n;
    return { user: { email: user.email, fullName: user.fullName }, portals, awaitingYourReply: unread };
  }
  private async ownParty(companyId: string, user: AuthUser, kind: 'customer' | 'supplier') { const p = (await this.parties(companyId, user.id)).find((x) => x.kind === kind); if (!p) throw new ForbiddenException(`You do not have ${kind} portal access`); return p; }
  /** Customer account: balance, open invoices (with days overdue) and unapplied payments. Only the user's own customer. */
  async customerAccount(companyId: string, user: AuthUser) {
    const p = await this.ownParty(companyId, user, 'customer');
    const inv = await this.q(`SELECT d.id, d.number, d.kind, d.doc_date::text AS doc_date, d.due_date::text AS due_date, d.currency, d.total::numeric(18,2)::text AS total, (CASE WHEN d.kind = 'credit_note' THEN -(d.total - d.amount_applied) ELSE d.total - d.amount_applied END)::numeric(18,2)::text AS open, GREATEST(0, CURRENT_DATE - d.due_date) AS days_overdue
      FROM ar_documents d WHERE d.company_id = $1 AND d.customer_id = $2 AND d.status = 'posted' AND d.deleted_at IS NULL AND d.total - d.amount_applied > 0 ORDER BY d.due_date, d.number`, [companyId, p.party_id]);
    const rec = await this.q(`SELECT r.number, r.receipt_date::text AS receipt_date, r.method, r.currency, r.amount::numeric(18,2)::text AS amount, (r.amount - r.amount_applied)::numeric(18,2)::text AS unapplied FROM ar_receipts r WHERE r.company_id = $1 AND r.customer_id = $2 AND r.status = 'posted' ORDER BY r.receipt_date DESC, r.number DESC LIMIT 20`, [companyId, p.party_id]);
    const sum = (rows: Row[], k: string, f: (r: Row) => boolean = () => true) => rows.filter(f).reduce((a, r) => a + Math.round(Number(r[k]) * 100), 0);
    const open = sum(inv, 'open'); const unapplied = sum(rec, 'unapplied'); const overdue = sum(inv, 'open', (r) => (r.days_overdue as number) > 0);
    const money = (c: number) => (c / 100).toFixed(2);
    return { customer: p.legal_name, openInvoices: inv, recentReceipts: rec, totals: { open: money(open), overdue: money(overdue), unappliedPayments: money(unapplied), balance: money(open - unapplied) } };
  }

  // ---- messages -----------------------------------------------------------------------------------------------------------------
  async createThread(companyId: string, user: AuthUser, i: z.infer<typeof threadIn>) {
    const p = await this.ownParty(companyId, user, i.kind); const id = uuidv7();
    await this.q('INSERT INTO portal_threads (id, company_id, party_id, kind, subject, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, p.party_id, i.kind, i.subject, user.id]);
    await this.q(`INSERT INTO portal_messages (id, thread_id, company_id, author_user_id, author_side, body) VALUES ($1,$2,$3,$4,'portal',$5)`, [uuidv7(), id, companyId, user.id, i.body]);
    await this.audit.record({ entity: 'portal_thread', entityId: id, action: 'create', after: { kind: i.kind, subject: i.subject }, companyId, actor: who(user) }); return this.thread(companyId, id, { userId: user.id });
  }
  /** `userId` limits to the portal user's own parties; omitted = staff view. */
  private async thread(companyId: string, id: string, scope: { userId?: string }) {
    const t = (await this.q(`SELECT t.id, t.kind, t.subject, t.status, t.last_message_at, t.last_side, t.created_at, p.legal_name AS party, u.email AS opened_by FROM portal_threads t JOIN md_parties p ON p.id = t.party_id JOIN iam_users u ON u.id = t.created_by
      WHERE t.id = $1 AND t.company_id = $2 ${scope.userId ? `AND t.party_id IN (SELECT customer_id FROM sales_portal_users WHERE company_id = $2 AND user_id = $3 UNION SELECT vendor_id FROM proc_portal_users WHERE company_id = $2 AND user_id = $3)` : ''}`, scope.userId ? [id, companyId, scope.userId] : [id, companyId]))[0];
    if (!t) throw new NotFoundException('Conversation not found');
    const messages = await this.q(`SELECT m.author_side AS side, u.full_name AS author, m.body, m.created_at FROM portal_messages m JOIN iam_users u ON u.id = m.author_user_id WHERE m.thread_id = $1 ORDER BY m.created_at, m.id`, [id]); return { ...t, messages } as Row & { messages: Row[] };
  }
  myThreads(companyId: string, user: AuthUser) { return this.q(`SELECT t.id, t.kind, t.subject, t.status, t.last_message_at, t.last_side FROM portal_threads t WHERE t.company_id = $1 AND t.party_id IN (SELECT customer_id FROM sales_portal_users WHERE company_id = $1 AND user_id = $2 UNION SELECT vendor_id FROM proc_portal_users WHERE company_id = $1 AND user_id = $2) ORDER BY t.last_message_at DESC LIMIT 100`, [companyId, user.id]); }
  getMyThread(companyId: string, user: AuthUser, id: string) { return this.thread(companyId, id, { userId: user.id }); }
  async postMine(companyId: string, user: AuthUser, id: string, body: string) {
    const t = await this.thread(companyId, id, { userId: user.id }); if (t.status === 'closed') throw new ConflictException('The conversation is closed; open a new one');
    await this.q(`INSERT INTO portal_messages (id, thread_id, company_id, author_user_id, author_side, body) VALUES ($1,$2,$3,$4,'portal',$5)`, [uuidv7(), id, companyId, user.id, body]); await this.q(`UPDATE portal_threads SET last_message_at = now(), last_side = 'portal' WHERE id = $1`, [id]); return this.thread(companyId, id, { userId: user.id });
  }
  inbox(companyId: string, q: z.infer<typeof inboxQ>) { return this.q(`SELECT t.id, t.kind, t.subject, t.status, t.last_message_at, t.last_side, p.legal_name AS party, u.email AS opened_by FROM portal_threads t JOIN md_parties p ON p.id = t.party_id JOIN iam_users u ON u.id = t.created_by WHERE t.company_id = $1 AND ($2::text IS NULL OR t.status = $2) ORDER BY (t.last_side = 'portal' AND t.status = 'open') DESC, t.last_message_at DESC LIMIT 200`, [companyId, q.status ?? null]); }
  getStaffThread(companyId: string, id: string) { return this.thread(companyId, id, {}); }
  async reply(companyId: string, user: AuthUser, id: string, i: z.infer<typeof messageIn>) {
    const t = (await this.q('SELECT created_by, subject, status FROM portal_threads WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!t) throw new NotFoundException('Conversation not found');
    await this.q(`INSERT INTO portal_messages (id, thread_id, company_id, author_user_id, author_side, body) VALUES ($1,$2,$3,$4,'staff',$5)`, [uuidv7(), id, companyId, user.id, i.body]);
    await this.q(`UPDATE portal_threads SET last_message_at = now(), last_side = 'staff', status = CASE WHEN $2 THEN 'closed' ELSE 'open' END WHERE id = $1`, [id, !!i.close]);
    await this.platform.notify({ userId: t.created_by as string, companyId, type: 'portal.reply', title: `Reply: ${t.subject as string}`, body: i.body.slice(0, 200), link: '/portal-hub', email: true }).catch(() => undefined);
    await this.audit.record({ entity: 'portal_thread', entityId: id, action: 'reply', after: { closed: !!i.close }, companyId, actor: who(user) }); return this.thread(companyId, id, {});
  }
}
