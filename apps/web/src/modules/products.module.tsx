import { Products } from '../masterdata/Products';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'products', group: 'masterdata', label: 'nav.products', permission: 'md.catalog.read', shortcut: 'c', component: Products });
