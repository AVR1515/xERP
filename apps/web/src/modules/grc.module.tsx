import { GrcPage } from '../grc/Grc';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'grc', group: 'governance', label: 'nav.grc', permission: 'grc.sod.read', component: GrcPage });
