import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { campaignRoi, isOverdue, leadGrade, leadScore, pipeline, winRate } from './crm-rules';

describe('CRM rules', () => {
  it('scores and grades leads', () => {
    expect(leadScore({ source: 'referral', email: 'a@b.co', phone: '1', companyName: 'Acme' })).toBe(90); expect(leadScore({ source: 'cold' })).toBe(5); expect(leadScore({ source: 'web', email: 'a@b.co' })).toBe(45);
    expect(leadGrade(90)).toBe('A'); expect(leadGrade(45)).toBe('B'); expect(leadGrade(5)).toBe('C');
  });
  it('weights the pipeline by stage probability with exact decimals', () => {
    const p = pipeline([{ id: 's1', probability: '25.00' }, { id: 's2', probability: '75.00' }], [{ stageId: 's1', amount: '1000.10' }, { stageId: 's1', amount: '500.00' }, { stageId: 's2', amount: '200.01' }]);
    expect(p.rows).toEqual([{ stageId: 's1', count: 2, amount: '1500.10', weighted: '375.02' }, { stageId: 's2', count: 1, amount: '200.01', weighted: '150.01' }]); expect(p).toMatchObject({ count: 3, amount: '1700.11', weighted: '525.03' });
  });
  it('computes win rate, campaign ROI and overdue activities', () => {
    expect(winRate(3, 1)).toBe('75.0'); expect(winRate(0, 0)).toBeNull(); expect(campaignRoi('5000.00', '1000.00')).toBe('400.0'); expect(campaignRoi('0', '500')).toBe('-100.0'); expect(campaignRoi('10', '0')).toBeNull();
    expect(isOverdue('2026-01-01', false, '2026-01-02')).toBe(true); expect(isOverdue('2026-01-01', true, '2026-01-02')).toBe(false); expect(isOverdue(null, false, '2026-01-02')).toBe(false);
  });
});

describe('CRM API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let admin: string, c1: string, c2: string, camp: string, lead: { id: string }, opp: { id: string; number: string }, stages: { id: string; code: string; kind: string; probability: string }[], customer: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: string } } }) => r.body.error.message;
  const stage = (code: string) => stages.find((s) => s.code === code)!.id;
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'R1', name: 'Crm One' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'R2', name: 'Crm Two' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('seeds the default pipeline and lets stage probabilities be tuned', async () => {
    stages = (await api('get', 'crm/stages').expect(200)).body; expect(stages.map((s) => s.code)).toEqual(['new', 'qualified', 'proposal', 'negotiation', 'won', 'lost']);
    expect((await api('put', `crm/stages/${stage('proposal')}`, { probability: 60 }).expect(200)).body.find((s: { code: string }) => s.code === 'proposal').probability).toBe('60.00');
    await api('put', `crm/stages/${stage('won')}`, { probability: 90 }).expect(400);
    expect((await api('get', 'crm/stages', undefined, admin, c2).expect(200)).body).toHaveLength(6); // each company has its own
  });
  it('captures scored leads, blocks duplicates and tracks campaigns', async () => {
    camp = (await api('post', 'crm/campaigns', { code: 'SPRING', name: 'Spring promo', channel: 'email', budget: '1000', status: 'active' }).expect(201)).body.id;
    await api('post', 'crm/campaigns', { code: 'SPRING', name: 'dup' }).expect(409);
    await api('post', 'crm/campaigns', { code: 'BAD', name: 'bad', startsOn: '2026-05-02', endsOn: '2026-05-01' }).expect(400);
    lead = (await api('post', 'crm/leads', { name: 'Maria Lopez', companyName: 'Lopez Bikes', email: 'maria@lopezbikes.test', phone: '787-555-0100', campaignId: camp }).expect(201)).body;
    expect(lead).toMatchObject({ number: 'LD-00001', source: 'campaign', score: 75, grade: 'A', status: 'new' });
    expect(msg(await api('post', 'crm/leads', { name: 'Maria again', email: 'MARIA@lopezbikes.test' }).expect(409))).toMatch(/already exists/);
    await api('post', 'crm/leads', { name: 'Cold Call', source: 'cold' }).expect(201);
    expect((await api('get', 'crm/leads').expect(200)).body.map((l: { name: string }) => l.name)).toEqual(['Maria Lopez', 'Cold Call']); // best score first
    await api('get', 'crm/leads', undefined, admin, c2).expect(200).then((r) => expect(r.body).toEqual([]));
    expect(msg(await api('post', `crm/leads/${lead.id}/convert`, { opportunityName: 'x', amount: '1' }).expect(409))).toMatch(/Qualify/);
  });
  it('logs activities with overdue tracking', async () => {
    const a = (await api('post', 'crm/activities', { type: 'call', subject: 'Intro call', leadId: lead.id, dueDate: '2020-01-01' }).expect(201)).body; expect(a).toMatchObject({ done: false, overdue: true });
    await api('post', 'crm/activities', { type: 'call', subject: 'bad' }).expect(400); // needs a lead or an opportunity
    await api('post', 'crm/activities', { type: 'note', subject: 'Both', leadId: lead.id, opportunityId: lead.id }).expect(400);
    expect((await api('post', 'crm/activities', { type: 'note', subject: 'Likes e-bikes', leadId: lead.id }).expect(201)).body.done).toBe(true);
    expect((await api('get', `crm/activities?leadId=${lead.id}&open=true`).expect(200)).body).toHaveLength(1);
    expect((await api('post', `crm/activities/${a.id}/complete`).expect(201)).body).toMatchObject({ done: true, overdue: false });
    await api('post', `crm/activities/${a.id}/complete`).expect(409);
    await api('post', `crm/activities/${a.id}/complete`, undefined, admin, c2).expect(404);
  });
  it('qualifies, converts a lead into customer and opportunity, and runs the pipeline to won', async () => {
    await api('post', `crm/leads/${lead.id}/status`, { status: 'disqualified' }).expect(400); // needs a reason
    await api('post', `crm/leads/${lead.id}/status`, { status: 'qualified' }).expect(201);
    const o0 = (await api('post', `crm/leads/${lead.id}/convert`, { opportunityName: 'Fleet of 20 bikes', amount: '12000', expectedClose: '2026-09-30' }).expect(201)).body;
    opp = o0; expect(o0).toMatchObject({ number: 'OP-00001', status: 'open', stage: 'New', customer: 'Lopez Bikes' }); customer = (o0 as unknown as { party_id: string }).party_id;
    const parties = (await api('get', 'parties?kind=customer').expect(200)).body; expect(parties.some((p: { legal_name: string }) => p.legal_name === 'Lopez Bikes')).toBe(true);
    expect((await api('get', 'crm/leads?status=converted').expect(200)).body[0]).toMatchObject({ opportunity_id: opp.id });
    await api('post', `crm/leads/${lead.id}/convert`, { opportunityName: 'again', amount: '1' }).expect(409);
    await api('post', `crm/opportunities/${opp.id}/stage`, { stageId: stage('proposal') }).expect(201);
    await api('put', `crm/opportunities/${opp.id}`, { amount: '15000' }).expect(200);
    const s = (await api('get', 'crm/summary').expect(200)).body; expect(s.pipeline).toMatchObject({ count: 1, amount: '15000.00', weighted: '9000.00' }); expect(s.leads).toMatchObject({ converted: 1, new: 1 });
    await api('post', `crm/opportunities/${opp.id}/stage`, { stageId: stage('proposal') }).expect(400);
    await api('post', `crm/opportunities/${opp.id}/stage`, { stageId: '019a0000-0000-7000-8000-000000000000' }).expect(400);
    const won = (await api('post', `crm/opportunities/${opp.id}/stage`, { stageId: stage('won') }).expect(201)).body;
    expect(won).toMatchObject({ status: 'won' }); expect(won.history.map((h: { to_stage: string }) => h.to_stage)).toEqual(['New', 'Proposal', 'Closed won']);
    await api('post', `crm/opportunities/${opp.id}/stage`, { stageId: stage('lost'), lostReason: 'x' }).expect(409);
    await api('put', `crm/opportunities/${opp.id}`, { amount: '1' }).expect(409);
    await api('get', `crm/opportunities/${opp.id}`, undefined, admin, c2).expect(404);
  });
  it('detects existing customers on convert, handles lost deals, and reports campaign ROI and win rate', async () => {
    const l2 = (await api('post', 'crm/leads', { name: 'Maria L', email: 'maria@lopezbikes.test', source: 'web' }).expect(201)).body; // the first lead is converted so the email is free again
    await api('post', `crm/leads/${l2.id}/status`, { status: 'qualified' }).expect(201);
    expect(msg(await api('post', `crm/leads/${l2.id}/convert`, { opportunityName: 'Second', amount: '500' }).expect(409))).toMatch(/already exists/);
    const o2 = (await api('post', `crm/leads/${l2.id}/convert`, { opportunityName: 'Second', amount: '500', partyId: customer }).expect(201)).body; expect(o2.customer).toBe('Lopez Bikes');
    await api('post', `crm/opportunities/${o2.id}/stage`, { stageId: stage('lost') }).expect(400); // reason required
    expect((await api('post', `crm/opportunities/${o2.id}/stage`, { stageId: stage('lost'), lostReason: 'Price' }).expect(201)).body).toMatchObject({ status: 'lost', lost_reason: 'Price' });
    const direct = (await api('post', 'crm/opportunities', { name: 'Direct', partyId: customer, amount: '800', campaignId: camp, stageId: stage('qualified') }).expect(201)).body; expect(direct.stage).toBe('Qualified');
    await api('post', 'crm/opportunities', { name: 'Bad', partyId: customer, amount: '1', stageId: stage('won') }).expect(400);
    const c = (await api('get', 'crm/campaigns').expect(200)).body.find((x: { code: string }) => x.code === 'SPRING'); expect(c).toMatchObject({ leads: 1, opportunities: 2, won: 1, roi: '1400.0', costPerLead: '1000.00' });
    expect((await api('get', 'crm/summary').expect(200)).body).toMatchObject({ winRate: '50.0', wonAmount: '15000.00' });
    expect((await api('get', 'crm/opportunities?status=open').expect(200)).body).toHaveLength(1);
    await expect(ctx.pool.query('DELETE FROM crm_stage_history')).rejects.toThrow(/append-only/);
    await http().get('/api/v1/crm/summary').set({ 'X-Company-Id': c1 }).expect(401);
  });
});
