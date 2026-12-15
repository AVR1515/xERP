import { defineModule } from '../shell/module';
import { AuditLog } from '../pages';

export default defineModule({ id: 'audit', group: 'administration', label: 'nav.audit', permission: 'audit.log.read', shortcut: 'a', component: AuditLog });
