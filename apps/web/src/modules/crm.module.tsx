import { Crm } from '../crm/Crm';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'crm', group: 'operations', label: 'nav.crm', permission: 'crm.pipeline.read', licenseModule: 'crm', component: Crm });
