import { Users } from '../admin/Users';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'users', group: 'administration', label: 'nav.users', permission: 'iam.users.read', shortcut: 'u', component: Users });
