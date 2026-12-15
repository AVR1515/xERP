import { DataTools } from '../masterdata/DataTools';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'data-tools', group: 'masterdata', label: 'nav.dataTools', permission: 'md.data.import', shortcut: 'd', component: DataTools });
