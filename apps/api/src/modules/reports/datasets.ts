/** The datasets reports can read. Every field is a fixed SQL expression: users choose fields by name, never write SQL. All datasets are pinned to the company with $1. */
export type FieldType = 'text' | 'number' | 'money' | 'date' | 'enum';
export interface Field { name: string; label: string; type: FieldType; sql: string; values?: string[]; groupable?: boolean; measurable?: boolean }
export interface Dataset { id: string; label: string; description: string; permission: string; from: string; fields: Field[]; defaultColumns: string[] }

const t = (name: string, label: string, sql: string, groupable = true): Field => ({ name, label, type: 'text', sql, groupable });
const d = (name: string, label: string, sql: string): Field => ({ name, label, type: 'date', sql, groupable: true });
const m = (name: string, label: string, sql: string): Field => ({ name, label, type: 'money', sql, measurable: true });
const n = (name: string, label: string, sql: string): Field => ({ name, label, type: 'number', sql, measurable: true });
const e = (name: string, label: string, sql: string, values: string[]): Field => ({ name, label, type: 'enum', sql, values, groupable: true });
const DOC_STATUS = ['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'void'];

export const DATASETS: Dataset[] = [
  {
    id: 'gl_entries', label: 'General ledger lines', description: 'Posted journal lines in the company currency.', permission: 'gl.journals.read',
    from: `gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id AND j.company_id = $1 AND j.status = 'posted' AND j.deleted_at IS NULL JOIN gl_accounts a ON a.id = l.account_id LEFT JOIN gl_cost_centers cc ON cc.id = l.cost_center_id WHERE TRUE`,
    fields: [d('entry_date', 'Date', 'j.entry_date'), t('journal', 'Journal', 'j.number'), t('source', 'Source', 'j.source'), t('account_code', 'Account', 'a.code'), t('account_name', 'Account name', 'a.name'),
      e('account_type', 'Account type', 'a.type', ['asset', 'liability', 'equity', 'revenue', 'expense']), t('cost_center', 'Cost center', 'cc.code'), t('description', 'Description', 'COALESCE(l.description, j.description)', false),
      m('debit', 'Debit', 'l.debit_base'), m('credit', 'Credit', 'l.credit_base'), m('net', 'Net (debit − credit)', 'l.debit_base - l.credit_base')],
    defaultColumns: ['entry_date', 'journal', 'account_code', 'account_name', 'description', 'debit', 'credit'],
  },
  {
    id: 'ar_documents', label: 'Customer documents', description: 'Invoices, debit and credit notes.', permission: 'ar.documents.read',
    from: `ar_documents d JOIN md_parties p ON p.id = d.customer_id WHERE d.company_id = $1 AND d.deleted_at IS NULL`,
    fields: [d('doc_date', 'Date', 'd.doc_date'), d('due_date', 'Due date', 'd.due_date'), t('number', 'Number', 'd.number'), e('kind', 'Type', 'd.kind', ['invoice', 'debit_note', 'credit_note']), e('status', 'Status', 'd.status', DOC_STATUS),
      t('customer', 'Customer', 'p.legal_name'), t('currency', 'Currency', 'd.currency'), m('subtotal', 'Subtotal', 'd.subtotal'), m('tax_total', 'Tax', 'd.tax_total'), m('total', 'Total', 'd.total')],
    defaultColumns: ['doc_date', 'number', 'customer', 'status', 'total'],
  },
  {
    id: 'ap_documents', label: 'Supplier documents', description: 'Supplier invoices, notes and prepayments.', permission: 'ap.documents.read',
    from: `ap_documents d JOIN md_parties p ON p.id = d.supplier_id WHERE d.company_id = $1 AND d.deleted_at IS NULL`,
    fields: [d('doc_date', 'Date', 'd.doc_date'), d('due_date', 'Due date', 'd.due_date'), t('number', 'Number', 'd.number'), t('supplier_ref', 'Supplier reference', 'd.supplier_ref', false), e('kind', 'Type', 'd.kind', ['invoice', 'debit_note', 'credit_note', 'prepayment']),
      e('status', 'Status', 'd.status', DOC_STATUS), t('supplier', 'Supplier', 'p.legal_name'), t('currency', 'Currency', 'd.currency'), m('subtotal', 'Subtotal', 'd.subtotal'), m('tax_total', 'Tax', 'd.tax_total'), m('total', 'Total', 'd.total')],
    defaultColumns: ['doc_date', 'number', 'supplier', 'status', 'total'],
  },
  {
    id: 'sales_lines', label: 'Sales order lines', description: 'Ordered, delivered and invoiced quantities by line.', permission: 'sales.orders.read',
    from: `sales_order_lines l JOIN sales_orders o ON o.id = l.order_id AND o.company_id = $1 AND o.deleted_at IS NULL JOIN md_parties c ON c.id = o.customer_id LEFT JOIN md_products p ON p.id = l.product_id WHERE TRUE`,
    fields: [d('order_date', 'Order date', 'o.order_date'), t('order', 'Order', 'o.number'), e('status', 'Status', 'o.status', ['draft', 'pending_approval', 'approved', 'rejected', 'partially_delivered', 'delivered', 'closed', 'cancelled']), t('customer', 'Customer', 'c.legal_name'),
      t('sku', 'SKU', 'p.sku'), t('product', 'Product', 'l.description'), n('qty', 'Quantity', 'l.qty'), n('delivered_qty', 'Delivered', 'l.delivered_qty'), n('invoiced_qty', 'Invoiced', 'l.invoiced_qty'),
      m('unit_price', 'Unit price', 'l.unit_price'), n('discount_pct', 'Discount %', 'l.discount_pct'), m('amount', 'Amount', 'l.amount')],
    defaultColumns: ['order_date', 'order', 'customer', 'sku', 'qty', 'unit_price', 'amount'],
  },
  {
    id: 'stock', label: 'Stock on hand', description: 'Quantity by product and location.', permission: 'inv.moves.read',
    from: `inv_stock_levels sl JOIN md_products p ON p.id = sl.product_id AND p.company_id = $1 JOIN inv_locations loc ON loc.id = sl.location_id JOIN inv_warehouses w ON w.id = loc.warehouse_id WHERE sl.company_id = $1`,
    fields: [t('sku', 'SKU', 'p.sku'), t('product', 'Product', 'p.name'), e('type', 'Type', 'p.type', ['goods', 'service', 'non_stock']), t('warehouse', 'Warehouse', 'w.code'), t('location', 'Location', 'loc.code'), n('qty', 'Quantity', 'sl.qty')],
    defaultColumns: ['sku', 'product', 'warehouse', 'location', 'qty'],
  },
  {
    id: 'pos_sales', label: 'Point-of-sale sales', description: 'Register sales with tax and payment status.', permission: 'pos.sales.read',
    from: `pos_sales s JOIN pos_registers r ON r.id = s.register_id WHERE s.company_id = $1`,
    fields: [d('sale_date', 'Date', 's.sale_date'), t('number', 'Number', 's.number'), t('register', 'Register', 'r.code'), e('status', 'Status', 's.status', ['completed', 'voided']), e('offline', 'Offline', `CASE WHEN s.offline THEN 'yes' ELSE 'no' END`, ['yes', 'no']),
      m('subtotal', 'Subtotal', 's.subtotal'), m('tax', 'Tax', 's.tax'), m('total', 'Total', 's.total')],
    defaultColumns: ['sale_date', 'number', 'register', 'status', 'total'],
  },
];
export const datasetById = (id: string) => DATASETS.find((x) => x.id === id);
