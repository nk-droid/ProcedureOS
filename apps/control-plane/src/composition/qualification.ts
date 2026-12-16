import type { QualificationGateway } from '@procedureos/contracts';
import { QualificationGatewayService } from '../modules/qualification/index.js';
import { manufacturingQualificationEngine } from './industry.js';

/**
 * Qualification wiring (S13). `qualificationGateway()` is the `QualificationGateway` S10's
 * runtime composition passes to the decision step (IF-35).
 */
export function qualificationGateway(): QualificationGateway {
  return new QualificationGatewayService(manufacturingQualificationEngine);
}
