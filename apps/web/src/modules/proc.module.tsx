import { Procurement } from '../procurement/Procurement';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'proc', group: 'operations', label: 'nav.proc', permission: 'proc.requisitions.read', licenseModule: 'proc', shortcut: 'q', component: Procurement });
