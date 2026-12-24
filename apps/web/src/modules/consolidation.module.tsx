import { ConsolidationPage } from '../consolidation/Consolidation';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'consolidation', group: 'finance', label: 'nav.consolidation', permission: 'con.reports.read', licenseModule: 'con', component: ConsolidationPage });
