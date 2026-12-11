import { mountEntry } from '../app/bootstrap.js';
import { WorkspaceApp } from '../app/WorkspaceApp.js';

mountEntry('workspace', (boot) => <WorkspaceApp boot={boot} />);
