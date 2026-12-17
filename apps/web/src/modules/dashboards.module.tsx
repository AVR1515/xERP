import { Dashboards } from '../reports/Dashboards';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'dashboards', group: 'finance', label: 'nav.dashboards', permission: 'rpt.dashboards.view', shortcut: 'g', component: Dashboards });
