// Only the API consumed by this desktop export. The optional packages are
// loaded by guarded dynamic imports. Absence still disables their features.
export interface Principal { readonly id: string; readonly role: string }
interface Action {
  description: string;
  params: Record<string, 'string' | 'boolean'>;
  constraints?: { param: string; op: 'starts_with'; value: string }[];
  approval?: { when: { param: string; op: 'eq'; value: boolean } };
}
export interface AuthorityContractInput {
  name: string;
  actor: Principal;
  actions: Record<string, Action>;
  protectedActions: Record<string, Action>;
}
export interface EvaluationDecision {
  readonly allowed: boolean;
  readonly status: 'GRANTED' | 'DENIED' | 'ESCALATION_REQUIRED';
  readonly code: string;
  readonly reason?: string;
  readonly boundProposalHash: string;
}
export declare class VolitionCore {
  constructor(contract: AuthorityContractInput, options?: { now?: () => Date });
  readonly contractHash: string | undefined;
  evaluate(input: { principal: Principal; effect: { capability: string; target: string; arguments?: Record<string, unknown> } }): EvaluationDecision;
  approve(action: string, args: Record<string, unknown>, issuedBy: string): void;
}
