import { Service } from '../service/Service';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'service', group: 'operations', label: 'nav.service', permission: 'svc.tickets.read', licenseModule: 'svc', component: Service });
