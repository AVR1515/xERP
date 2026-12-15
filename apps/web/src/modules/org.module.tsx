import { defineModule } from '../shell/module';
import { Organization } from '../pages';

export default defineModule({ id: 'org', group: 'administration', label: 'nav.org', permission: 'org.companies.read', shortcut: 'o', component: Organization });
