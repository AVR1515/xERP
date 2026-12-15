import { useQuery } from '@tanstack/react-query';
import { request, useSession, type Company } from './api/session';

function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>;
}

export function Organization() {
  const { companyId } = useSession();
  const companies = useQuery({ queryKey: ['companies'], queryFn: () => request<Company[]>('GET', '/api/v1/org/companies') });
  const enabled = !!companyId;
  const legal = useQuery({ queryKey: ['legal', companyId], enabled, queryFn: () => request<{ id: string; legal_name: string; tax_id: string | null; state: string | null; status: string }[]>('GET', '/api/v1/org/legal-entities') });
  const branches = useQuery({ queryKey: ['branches', companyId], enabled, queryFn: () => request<{ id: string; code: string; name: string; address: string | null; status: string }[]>('GET', '/api/v1/org/branches') });
  const depts = useQuery({ queryKey: ['depts', companyId], enabled, queryFn: () => request<{ id: string; code: string; name: string; parent_id: string | null; status: string }[]>('GET', '/api/v1/org/departments') });
  const active = companies.data?.find((c) => c.id === companyId);

  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">Administration</div><h1>Organization</h1></div></div>

      <section className="panel">
        <div className="panel-head"><h2>Companies</h2><span className="muted">{companies.data?.length ?? 0} accessible</span></div>
        <table className="table">
          <thead><tr><th>Code</th><th>Name</th><th>Currency</th><th>Time zone</th><th>Status</th></tr></thead>
          <tbody>
            {companies.data?.map((c) => (
              <tr key={c.id} className={c.id === companyId ? 'row-active' : ''}>
                <td className="mono">{c.code}</td><td>{c.name}{c.id === companyId && <span className="tag">Active</span>}</td>
                <td>{c.base_currency}</td><td>{c.timezone}</td>
                <td><span className={`badge${c.status === 'active' ? ' badge-active' : ''}`}>{c.status}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className="grid-2">
        <section className="panel">
          <div className="panel-head"><h2>Legal entities</h2><span className="muted">{active?.name}</span></div>
          <table className="table">
            <thead><tr><th>Legal name</th><th>Tax ID</th><th>State</th></tr></thead>
            <tbody>{legal.data?.map((l) => <tr key={l.id}><td>{l.legal_name}</td><td className="mono">{l.tax_id ?? '—'}</td><td>{l.state ?? '—'}</td></tr>)}</tbody>
          </table>
          {legal.data?.length === 0 && <Empty text="No legal entities yet." />}
        </section>
        <section className="panel">
          <div className="panel-head"><h2>Branches</h2><span className="muted">{active?.name}</span></div>
          <table className="table">
            <thead><tr><th>Code</th><th>Name</th><th>Status</th></tr></thead>
            <tbody>{branches.data?.map((b) => <tr key={b.id}><td className="mono">{b.code}</td><td>{b.name}</td><td><span className="badge">{b.status}</span></td></tr>)}</tbody>
          </table>
          {branches.data?.length === 0 && <Empty text="No branches yet." />}
        </section>
      </div>

      <section className="panel">
        <div className="panel-head"><h2>Departments</h2><span className="muted">{active?.name}</span></div>
        <table className="table">
          <thead><tr><th>Code</th><th>Name</th><th>Parent</th></tr></thead>
          <tbody>{depts.data?.map((d) => <tr key={d.id}><td className="mono">{d.code}</td><td>{d.name}</td><td>{depts.data?.find((p) => p.id === d.parent_id)?.name ?? '—'}</td></tr>)}</tbody>
        </table>
        {depts.data?.length === 0 && <Empty text="No departments yet." />}
      </section>
    </>
  );
}

interface AuditItem { id: string; occurred_at: string; actor_email: string | null; entity: string; entity_id: string | null; action: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }

function summarize(i: AuditItem): string {
  const a = i.after ?? {};
  if (i.action === 'set_roles') return `${(i.after as unknown as unknown[] | null)?.length ?? 0} role assignment(s)`;
  if (i.action === 'set_permissions') return `${(i.after as unknown as unknown[] | null)?.length ?? 0} permission(s)`;
  const label = (a.name ?? a.legal_name ?? a.full_name ?? a.email ?? a.code ?? '') as string;
  if (i.action === 'update' && i.before && i.after) {
    const changed = Object.keys(i.after).filter((k) => !['version', 'updated_at'].includes(k) && JSON.stringify(i.after![k]) !== JSON.stringify(i.before![k]));
    return changed.length ? `Changed ${changed.join(', ')}` : 'Updated';
  }
  return label;
}

export function AuditLog() {
  const q = useQuery({ queryKey: ['audit'], queryFn: () => request<{ items: AuditItem[]; nextCursor: string | null }>('GET', '/api/v1/audit?limit=100'), refetchInterval: 15000 });
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">Administration</div><h1>Audit log</h1></div></div>
      <section className="panel">
        <div className="panel-head"><h2>Recent activity</h2><span className="muted">Append-only record of every change</span></div>
        <table className="table">
          <thead><tr><th>When</th><th>User</th><th>Action</th><th>Record</th><th>Detail</th></tr></thead>
          <tbody>
            {q.data?.items.map((i) => (
              <tr key={i.id}>
                <td className="mono nowrap">{new Date(i.occurred_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}</td>
                <td>{i.actor_email ?? <span className="muted">system</span>}</td>
                <td><span className="badge">{i.action.replace('_', ' ')}</span></td>
                <td>{i.entity.replace('_', ' ')}</td>
                <td className="muted">{summarize(i)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {q.isError && <Empty text="You do not have permission to view the audit log." />}
      </section>
    </>
  );
}
