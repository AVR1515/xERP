import { Reports } from '../reports/Reports';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'reports', group: 'finance', label: 'nav.reports', permission: 'rpt.reports.run', shortcut: 'e', component: Reports });
