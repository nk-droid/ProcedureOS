import { DomainRejection } from '@procedureos/kernel';

/** A procedure the caller's tenant does not have (or that vanished after S8). */
export const notFoundProcedure = () =>
  new DomainRejection('NOT_FOUND', { reason: 'PROCEDURE_NOT_FOUND' });
