import { ContractsPage } from '../contracts/Contracts';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'contracts', group: 'operations', label: 'nav.contracts', permission: 'ctr.contracts.read', licenseModule: 'ctr', component: ContractsPage });
