import { Hcm } from '../hcm/Hcm';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'hcm', group: 'people', label: 'nav.hcm', permission: 'hcm.employees.read', licenseModule: 'hcm', shortcut: 'f', component: Hcm });
