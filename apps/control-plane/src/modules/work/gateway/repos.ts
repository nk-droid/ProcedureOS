import type { Clock } from '@procedureos/contracts';
import { ApprovalRecordsRepository } from '../repo/approval-records.repo.js';
import { AssignmentsRepository } from '../repo/assignments.repo.js';
import { FormsRepository } from '../repo/forms.repo.js';
import { StepInputsRepository } from '../repo/step-inputs.repo.js';

export type WorkRepos = {
  readonly forms: FormsRepository;
  readonly assignments: AssignmentsRepository;
  readonly stepInputs: StepInputsRepository;
  readonly approvals: ApprovalRecordsRepository;
};

export const createWorkRepos = (clock: Clock): WorkRepos => ({
  forms: new FormsRepository(),
  assignments: new AssignmentsRepository(clock),
  stepInputs: new StepInputsRepository(),
  approvals: new ApprovalRecordsRepository(),
});
