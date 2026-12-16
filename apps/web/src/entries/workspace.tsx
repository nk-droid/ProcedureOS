import { mountEntry } from '../app/bootstrap.js';
import { WorkspaceApp } from '../app/WorkspaceApp.js';
import { registerWorkSlots } from '../features/registerWorkSlots.js';

registerWorkSlots();
mountEntry('workspace', (boot) => <WorkspaceApp boot={boot} />);
