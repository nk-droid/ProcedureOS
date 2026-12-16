import { mountEntry } from '../app/bootstrap.js';
import { IssuePanelApp } from '../features/issue-panel/IssuePanelApp.js';

mountEntry('issue-panel', (boot) => <IssuePanelApp boot={boot} />);
