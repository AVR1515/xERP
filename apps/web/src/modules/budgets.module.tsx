import { BudgetsPage } from '../budgets/Budgets';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'budgets', group: 'finance', label: 'nav.budgets', permission: 'bud.budgets.read', licenseModule: 'bud', component: BudgetsPage });
