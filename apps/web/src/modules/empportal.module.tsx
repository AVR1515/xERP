import { Portal } from '../hcm/Portal';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'empportal', group: 'people', label: 'nav.empportal', permission: 'hcm.portal.self', licenseModule: 'hcm', component: Portal });
