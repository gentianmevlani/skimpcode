/**
 * Proving an answer at the moment its number is made: picks the basis for the kind (selling kinds first, then contractor
 * kinds), builds the proof and stores it. It never throws and never blocks an answer: a basis that fails is an unknown
 * proof, a store that cannot save still hands the proof back, and anything worse is no proof at all.
 */
import { SOURCES, type AnswerData, type AskPlan } from './data';
import { buildProof, saveProof, type BasisContext, type Proof, type ProofBasis, type ProofStore } from './proof';
import { billingBasis } from './proof-bases-billing';
import { shopBasis } from './proof-bases-shop';
import { ymd } from './sample/plumbline';

export async function basisFor(ctx: BasisContext): Promise<ProofBasis | null> {
  return (await shopBasis(ctx)) ?? (await billingBasis(ctx));
}

export async function proveAnswer(
  store: ProofStore,
  input: { key: string; question: string; plan: AskPlan; data: AnswerData; empty: boolean; now: Date; cursor?: number },
): Promise<Proof | undefined> {
  try {
    let basis: ProofBasis | null = null;
    if (!input.empty) {
      try {
        basis = await basisFor({ store, plan: input.plan, data: input.data, today: ymd(input.now), now: input.now });
      } catch {
        basis = null;
      }
    }
    const proof = await buildProof(store, {
      key: input.key, question: input.question, plan: input.plan, now: input.now, empty: input.empty,
      emptyReason: `SkimpCode has no ${SOURCES[input.plan.kind].name} for your business yet.`, basis,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    });
    try {
      await saveProof(store, proof);
    } catch {
      // A store that cannot keep it (an older table set, a phone copy) still shows the proof it just worked out.
    }
    return proof;
  } catch {
    return undefined;
  }
}
