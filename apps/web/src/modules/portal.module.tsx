import { Portal } from '../procurement/Portal';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'portal', group: 'operations', label: 'nav.portal', permission: 'proc.portal.use', licenseModule: 'proc', shortcut: 'k', component: Portal });
