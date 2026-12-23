import { ProjectsPage } from '../projects/Projects';
import { defineModule } from '../shell/module';

export default defineModule({ id: 'projects', group: 'operations', label: 'nav.projects', permission: 'prj.projects.read', licenseModule: 'prj', component: ProjectsPage });
