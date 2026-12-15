import { License } from '../admin/License';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'license', group: 'administration', label: 'nav.license', permission: 'licensing.license.read', shortcut: 'i', component: License });
