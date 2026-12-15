import { FinReports } from '../finreports/FinReports';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'finreports', group: 'finance', label: 'nav.finreports', permission: 'reports.finance.read', shortcut: 'r', component: FinReports });
