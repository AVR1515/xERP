import { Expenses } from '../hcm/Portal';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'expenses', group: 'people', label: 'nav.expenses', permission: 'hcm.expenses.submit', licenseModule: 'hcm', component: Expenses });
