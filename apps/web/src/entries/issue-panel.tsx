import { mountEntry } from '../app/bootstrap.js';
import { ContextualApp } from '../app/ContextualApp.js';

mountEntry('issue-panel', () => <ContextualApp />);
