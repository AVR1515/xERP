import { ReportDelivery } from '../reports/ReportDelivery';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'reportdelivery', group: 'finance', label: 'nav.reportDelivery', permission: 'rpt.reports.run', shortcut: 'm', component: ReportDelivery });
