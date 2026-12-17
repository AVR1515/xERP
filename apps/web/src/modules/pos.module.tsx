import { Pos } from '../pos/Pos';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'pos', group: 'operations', label: 'nav.pos', permission: 'pos.sales.create', licenseModule: 'sales', shortcut: 'w', component: Pos });
