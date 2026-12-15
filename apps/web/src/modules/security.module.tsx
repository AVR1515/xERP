import { defineModule } from '../shell/module';
import { Security } from '../Security';

export default defineModule({ id: 'security', group: 'administration', label: 'nav.security', shortcut: 's', component: Security });
