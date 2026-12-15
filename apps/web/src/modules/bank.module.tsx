import { Banking } from '../banking/Banking';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'bank', group: 'finance', label: 'nav.bank', permission: 'bank.statements.read', licenseModule: 'bank', shortcut: 'b', component: Banking });
