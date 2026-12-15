import { Inventory } from '../inventory/Inventory';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'inv', group: 'operations', label: 'nav.inv', permission: 'inv.moves.read', licenseModule: 'inv', shortcut: 'v', component: Inventory });
