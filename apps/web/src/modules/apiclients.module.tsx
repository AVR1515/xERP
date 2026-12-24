import { ApiClientsPage } from '../apiaccess/ApiClients';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'api-clients', group: 'administration', label: 'nav.apiclients', permission: 'api.clients.read', component: ApiClientsPage });
