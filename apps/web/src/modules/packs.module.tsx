import { PacksPage } from '../packs/Packs';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'packs', group: 'administration', label: 'nav.packs', permission: 'cp.packs.read', component: PacksPage });
