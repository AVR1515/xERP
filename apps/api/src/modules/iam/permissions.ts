import { SetMetadata } from '@nestjs/common';

/** Permission catalog. Format: <module>.<resource>.<action>. Modules append their own entries. */
export const PERMISSIONS = [
  { code: 'iam.users.read', description: 'View users' },
  { code: 'iam.users.create', description: 'Create users' },
  { code: 'iam.users.update', description: 'Update, disable and reset users' },
  { code: 'iam.roles.read', description: 'View roles and permissions' },
  { code: 'iam.roles.manage', description: 'Create roles and edit their permissions' },
  { code: 'iam.auth.manage', description: 'Configure sign-in providers (OIDC, SAML, LDAP)' },
  { code: 'org.companies.create', description: 'Create companies (instance-wide access only)' },
  { code: 'org.companies.read', description: 'View the active company' },
  { code: 'org.companies.update', description: 'Edit the active company' },
  { code: 'org.structure.read', description: 'View legal entities, branches and departments' },
  { code: 'org.structure.manage', description: 'Manage legal entities, branches and departments' },
  { code: 'locale.rates.read', description: 'View exchange rates and convert amounts' },
  { code: 'locale.rates.manage', description: 'Maintain exchange rates' },
  { code: 'platform.comments.read', description: 'Read comments on records' },
  { code: 'platform.comments.write', description: 'Comment on records' },
  { code: 'platform.comments.moderate', description: 'Delete other users\' comments' },
  { code: 'platform.attachments.read', description: 'Download attachments' },
  { code: 'platform.attachments.write', description: 'Upload and delete attachments' },
  { code: 'platform.tags.read', description: 'View tags' },
  { code: 'platform.tags.manage', description: 'Create, edit and delete tags' },
  { code: 'platform.tags.apply', description: 'Apply and remove tags on records' },
  { code: 'platform.numbering.read', description: 'View document numbering series' },
  { code: 'platform.numbering.manage', description: 'Configure document numbering series' },
  { code: 'platform.customfields.read', description: 'View custom fields and their values' },
  { code: 'platform.customfields.write', description: 'Edit custom field values on records' },
  { code: 'platform.customfields.manage', description: 'Define custom fields' },
  { code: 'workflow.policies.read', description: 'View approval policies' },
  { code: 'workflow.policies.manage', description: 'Configure approval policies' },
  { code: 'workflow.requests.read', description: 'View approval requests and history' },
  { code: 'workflow.requests.submit', description: 'Submit, decide, cancel and delegate approvals (decisions still require being a step approver)' },
  { code: 'tax.rates.read', description: 'View tax jurisdictions, codes and rates' },
  { code: 'tax.rates.manage', description: 'Maintain tax jurisdictions, codes and rates' },
  { code: 'tax.exemptions.read', description: 'View customer tax-exemption certificates' },
  { code: 'tax.exemptions.manage', description: 'Record and revoke tax-exemption certificates' },
  { code: 'tax.settings.manage', description: 'Choose the tax calculation provider' },
  { code: 'tax.calc.run', description: 'Calculate taxes for a document' },
  { code: 'ap.settings.manage', description: 'Configure AP control, advances and withholding accounts' },
  { code: 'ap.documents.read', description: 'View supplier invoices, notes and prepayments' },
  { code: 'ap.documents.create', description: 'Create, edit and submit supplier documents' },
  { code: 'ap.documents.post', description: 'Post approved supplier documents to the ledger' },
  { code: 'ap.documents.void', description: 'Void posted supplier documents (reverses the entry)' },
  { code: 'ap.applications.manage', description: 'Apply credit notes and prepayments to invoices' },
  { code: 'ap.bank.read', description: 'View company bank accounts used for payments' },
  { code: 'ap.bank.manage', description: 'Maintain company bank accounts (routing, ACH ids, check numbering)' },
  { code: 'ap.payments.read', description: 'View supplier payment batches' },
  { code: 'ap.payments.create', description: 'Build, edit and submit supplier payment batches' },
  { code: 'ap.payments.release', description: 'Release approved batches and download ACH / positive-pay files' },
  { code: 'ap.payments.void', description: 'Void issued supplier payments' },
  { code: 'ap.taxforms.read', description: 'View 1099 and 480.6 information-return reports (tax IDs masked)' },
  { code: 'ap.taxforms.manage', description: 'Set supplier 1099 / 480.6 profiles' },
  { code: 'ap.taxforms.export', description: 'Export information returns with full tax IDs (audited)' },
  { code: 'licensing.license.read', description: 'View licence status and limits' },
  { code: 'licensing.license.manage', description: 'Install licences' },
  { code: 'md.parties.read', description: 'View customers, suppliers, employees and other parties' },
  { code: 'md.parties.manage', description: 'Create and edit parties, contacts, addresses and bank accounts' },
  { code: 'md.parties.reveal', description: 'See full tax IDs and bank account numbers (audited)' },
  { code: 'md.parties.merge', description: 'Detect duplicate parties and merge them (irreversible, audited)' },
  { code: 'gl.chart.read', description: 'View the chart of accounts, books, dimensions, cost centers and funds' },
  { code: 'gl.chart.manage', description: 'Maintain the chart of accounts, books, dimensions, cost centers and funds' },
  { code: 'gl.periods.read', description: 'View fiscal years and periods' },
  { code: 'gl.periods.manage', description: 'Create fiscal years; open and close periods and per-module period status' },
  { code: 'gl.periods.reopen', description: 'Reopen closed periods' },
  { code: 'gl.periods.close_year', description: 'Run the year-end close (closing entries, periods, fiscal year)' },
  { code: 'gl.periods.lock', description: 'Permanently lock periods and fiscal years' },
  { code: 'gl.journals.read', description: 'View journal entries' },
  { code: 'gl.journals.create', description: 'Create, edit, submit and delete draft journal entries' },
  { code: 'gl.journals.post', description: 'Post approved journal entries to the ledger' },
  { code: 'gl.posting.read', description: 'View posting rules and preview what an event would post' },
  { code: 'gl.posting.manage', description: 'Maintain event posting rules' },
  { code: 'gl.events.read', description: 'View accounting events and their outcome' },
  { code: 'gl.events.submit', description: 'Submit accounting events and retry failed ones' },
  { code: 'gl.journals.reverse', description: 'Reverse posted journals and run automatic reversals' },
  { code: 'gl.recurring.read', description: 'View recurring journal templates' },
  { code: 'gl.recurring.manage', description: 'Maintain recurring journal templates and run them' },
  { code: 'gl.revaluation.run', description: 'Run foreign-currency revaluation' },
  { code: 'gl.reports.read', description: 'Run ledger, trial balance, balance sheet and income statement reports with drill-down' },
  { code: 'md.catalog.read', description: 'View products, categories, units and barcodes' },
  { code: 'md.catalog.manage', description: 'Maintain the product catalog' },
  { code: 'md.data.import', description: 'Bulk-import master data from CSV/Excel (also needs the manage permission of the target data)' },
  { code: 'md.data.export', description: 'Export master data to CSV/Excel' },
  { code: 'md.commercial.read', description: 'View payment terms, price lists and delivery terms' },
  { code: 'md.commercial.manage', description: 'Maintain payment terms, methods, price lists and party defaults' },
  { code: 'audit.log.read', description: 'View the audit log' },
] as const;

export const ALL_PERMISSION_CODES: string[] = PERMISSIONS.map((p) => p.code);

export const PUBLIC_KEY = 'xerp:public';
export const AUTHENTICATED_KEY = 'xerp:authenticated';
export const PERMISSIONS_KEY = 'xerp:permissions';
export const COMPANY_SCOPED_KEY = 'xerp:company-scoped';

/** No authentication required. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Any signed-in user. */
export const Authenticated = () => SetMetadata(AUTHENTICATED_KEY, true);
/** Signed-in user holding ALL listed permissions. */
export const RequirePermission = (...codes: string[]) => SetMetadata(PERMISSIONS_KEY, codes);
/** The request must carry `X-Company-Id`; permissions are evaluated for that company and data is confined to it. */
export const CompanyScoped = () => SetMetadata(COMPANY_SCOPED_KEY, true);
