/**
 * Stage 2: Deterministic Scene/DOM Interpreter + Optional VLM Hook (`src/interpreter.mjs`).
 *
 * Works identically across browser DOM observations and 3D spatial scene observations:
 *   - Extracts interactive objects, spatial/DOM bounds, geometric & structural relationships,
 *     and available action affordances.
 *   - Grounds goals deterministically with 0 VLM tokens whenever possible (or via compounded
 *     capabilities), invoking `vlmInterpretFn` only for novel/ambiguous scenes when provided.
 */

import {
  inspectIntentSafetyAndAmbiguity,
  tokenizeSemanticText,
} from '../../capability-resolver/src/index.mjs';

function rectsOverlap(a, b) {
  return (
    a.xPx < b.xPx + b.widthPx &&
    a.xPx + a.widthPx > b.xPx &&
    a.yPx < b.yPx + b.heightPx &&
    a.yPx + a.heightPx > b.yPx
  );
}

function rectContains(outer, inner) {
  return (
    inner.xPx >= outer.xPx &&
    inner.yPx >= outer.yPx &&
    inner.xPx + inner.widthPx <= outer.xPx + outer.widthPx &&
    inner.yPx + inner.heightPx <= outer.yPx + outer.heightPx
  );
}

function extractRelationships(elements) {
  const relationships = [];
  const byId = new Map(elements.map((e) => [e.id, e]));

  for (let i = 0; i < elements.length; i += 1) {
    const a = elements[i];
    if (a.parentId && byId.has(a.parentId)) {
      relationships.push({ type: 'child_of', from: a.selector, to: byId.get(a.parentId).selector });
    }
    for (let j = i + 1; j < elements.length; j += 1) {
      const b = elements[j];
      const ba = a.bounds;
      const bb = b.bounds;

      if (rectsOverlap(ba, bb)) {
        if ((a.visibility?.zIndex ?? 0) > (b.visibility?.zIndex ?? 0)) {
          relationships.push({ type: 'overlays', from: a.selector, to: b.selector });
        } else if ((b.visibility?.zIndex ?? 0) > (a.visibility?.zIndex ?? 0)) {
          relationships.push({ type: 'overlays', from: b.selector, to: a.selector });
        } else if (rectContains(ba, bb)) {
          relationships.push({ type: 'contains', from: a.selector, to: b.selector });
        } else if (rectContains(bb, ba)) {
          relationships.push({ type: 'contains', from: b.selector, to: a.selector });
        }
      } else {
        if (ba.xPx + ba.widthPx <= bb.xPx) {
          relationships.push({ type: 'left_of', from: a.selector, to: b.selector });
        } else if (bb.xPx + bb.widthPx <= ba.xPx) {
          relationships.push({ type: 'left_of', from: b.selector, to: a.selector });
        }
        if (ba.yPx + ba.heightPx <= bb.yPx) {
          relationships.push({ type: 'above', from: a.selector, to: b.selector });
        } else if (bb.yPx + bb.heightPx <= ba.yPx) {
          relationships.push({ type: 'above', from: b.selector, to: a.selector });
        }
      }

      if (a.spatial3d?.position && b.spatial3d?.position) {
        const [ax, ay, az] = a.spatial3d.position;
        const [bx, by, bz] = b.spatial3d.position;
        const dist = Math.hypot(ax - bx, ay - by, az - bz);
        if (dist <= 4.0) {
          relationships.push({
            type: 'near_3d',
            from: a.selector,
            to: b.selector,
            distance: Number(dist.toFixed(3)),
          });
        }
      }
    }
  }
  return relationships;
}

const ACTION_ALIAS_MAP = new Map([
  ['press', 'click'],
  ['tap', 'click'],
  ['push', 'click'],
  ['submit', 'click'],
  ['click', 'click'],
  ['toggle', 'toggle'],
  ['flip', 'toggle'],
  ['switch', 'toggle'],
  ['check', 'toggle'],
  ['activate', 'activate'],
  ['engage', 'activate'],
  ['trigger', 'activate'],
  ['enable', 'activate'],
  ['open', 'open'],
  ['unlock', 'open'],
  ['type', 'type'],
  ['enter', 'type'],
  ['fill', 'type'],
  ['move', 'move'],
  ['translate', 'move'],
  ['slide', 'move'],
  ['rotate', 'rotate'],
  ['turn', 'rotate'],
  ['grab', 'grab'],
  ['pick', 'grab'],
  ['inspect', 'inspect'],
]);

function scoreGoalAgainstElement(goalTokens, goalRawLower, element) {
  const elSource = [
    element.label,
    element.selector,
    element.kind,
    element.role,
    element.hint,
  ]
    .filter(Boolean)
    .join(' ');
  const elTokens = new Set(tokenizeSemanticText(elSource));

  let matchedTokens = 0;
  for (const t of goalTokens) {
    if (elTokens.has(t)) matchedTokens += 1;
  }

  // Require at least one non-action entity/label token overlap to ground deterministically
  const nonActionGoalTokens = goalTokens.filter((t) => !ACTION_ALIAS_MAP.has(t));
  let entityHits = 0;
  for (const t of nonActionGoalTokens) {
    if (elTokens.has(t)) entityHits += 1;
  }

  // Explicit selector mention is a strong deterministic signal
  const exactSelectorMention =
    element.selector && goalRawLower.includes(element.selector.toLowerCase());
  const exactLabelMention =
    element.label && element.label.trim().length >= 3 && goalRawLower.includes(element.label.trim().toLowerCase());

  let chosenAction = element.affordances[0] || 'click';
  for (const tok of goalTokens) {
    const mapped = ACTION_ALIAS_MAP.get(tok);
    if (mapped && element.affordances.includes(mapped)) {
      chosenAction = mapped;
      break;
    }
  }

  const denom = Math.max(1, nonActionGoalTokens.length);
  let confidence = entityHits / denom;
  if (exactSelectorMention) confidence = Math.max(confidence, 0.94);
  if (exactLabelMention) confidence = Math.max(confidence, 0.88);
  if (entityHits === 0 && !exactSelectorMention && !exactLabelMention) {
    confidence = 0;
  }
  if (matchedTokens > 0 && confidence > 0) {
    confidence = Math.min(0.98, Number((confidence * 0.85 + 0.12).toFixed(4)));
  }

  return {
    element,
    actionKind: chosenAction,
    confidence: Number(confidence.toFixed(4)),
    entityHits,
    matchedTokens,
  };
}

/**
 * Stage 2: Interpret an `Observation` into objects, bounds, relationships, affordances,
 * and (when a goal is supplied) an action target grounding.
 */
export async function interpretObservation(
  observation,
  {
    goal = null,
    targetSelector = null,
    actionKind = null,
    actionParams = {},
    vlmInterpretFn = null,
    compoundedGrounding = null,
    forceVlm = false,
    minDeterministicConfidence = 0.65,
  } = {},
) {
  const elements = Array.isArray(observation?.elements) ? observation.elements : [];
  const objects = elements.map((el) => ({
    id: el.id,
    selector: el.selector,
    kind: el.kind,
    role: el.role,
    label: el.label,
    interactive: el.affordances.length > 0 && !el.state?.disabled,
    bounds: el.bounds,
    cssBox: el.cssBox,
    spatial3d: el.spatial3d,
    affordances: [...el.affordances],
    wcagContrastRatio: el.wcagContrastRatio,
    visualPatch: el.visualPatch,
    visibility: el.visibility,
    state: el.state,
  }));

  const relationships = extractRelationships(elements);
  const affordances = [];
  for (const obj of objects) {
    for (const act of obj.affordances) {
      affordances.push({
        selector: obj.selector,
        actionKind: act,
        label: obj.label,
        kind: obj.kind,
        interactive: obj.interactive,
      });
    }
  }

  const baseResult = {
    observationId: observation.observationId,
    adapterKind: observation.adapterKind,
    objects,
    relationships,
    affordances,
    vlmCalls: 0,
    vlmTokensUsed: 0,
    source: 'deterministic_scene_interpreter',
    targetGrounding: null,
    safetyBlocked: null,
  };

  if (!goal && !targetSelector) {
    return baseResult;
  }

  // Safety/modifier trap check BEFORE invoking any VLM hook
  if (goal) {
    const safety = inspectIntentSafetyAndAmbiguity(goal);
    if (safety.blocked) {
      return {
        ...baseResult,
        safetyBlocked: safety,
      };
    }
  }

  // 1. Explicit targetSelector supplied by caller
  if (targetSelector) {
    const el = elements.find((e) => e.selector === targetSelector || e.id === targetSelector);
    if (el) {
      return {
        ...baseResult,
        targetGrounding: {
          targetSelector: el.selector,
          actionKind: actionKind || el.affordances[0] || 'click',
          actionParams,
          confidence: 0.99,
          expectedPostcondition: null,
          groundedBy: 'explicit_selector',
        },
      };
    }
  }

  // 2. Fast compounded perceptual grounding (0 VLM calls!)
  if (compoundedGrounding && !forceVlm) {
    const matchedEl = elements.find(
      (e) =>
        e.selector === compoundedGrounding.targetSelector ||
        (compoundedGrounding.domAnchorDigest && e.domAnchorDigest === compoundedGrounding.domAnchorDigest),
    );
    if (matchedEl) {
      return {
        ...baseResult,
        source: 'compounded_deterministic',
        targetGrounding: {
          targetSelector: matchedEl.selector,
          actionKind: actionKind || compoundedGrounding.actionKind || matchedEl.affordances[0] || 'click',
          actionParams: { ...(compoundedGrounding.actionParams || {}), ...actionParams },
          confidence: 0.97,
          expectedPostcondition: compoundedGrounding.expectedPostcondition || null,
          groundedBy: 'compounded_capability',
        },
      };
    }
  }

  // 3. Deterministic scene/DOM lexical + affordance scoring
  const goalStr = String(goal || '');
  const goalLower = goalStr.toLowerCase();
  const goalTokens = tokenizeSemanticText(goalStr);
  const scored = elements
    .map((el) => scoreGoalAgainstElement(goalTokens, goalLower, el))
    .sort((a, b) => b.confidence - a.confidence);

  const top = scored[0] || null;
  const runnerUp = scored[1] || null;
  const margin = top && runnerUp ? top.confidence - runnerUp.confidence : top ? top.confidence : 0;

  if (!forceVlm && top && top.confidence >= minDeterministicConfidence && margin >= 0.08) {
    return {
      ...baseResult,
      targetGrounding: {
        targetSelector: top.element.selector,
        actionKind: actionKind || top.actionKind,
        actionParams,
        confidence: top.confidence,
        expectedPostcondition: null,
        groundedBy: 'deterministic_scene_interpreter',
      },
    };
  }

  // 4. Optional VLM fallback hook for novel / unlabeled / visually-grounded scenes
  if (typeof vlmInterpretFn === 'function') {
    const vlmOut = await vlmInterpretFn({
      observation,
      goal: goalStr,
      deterministicInterpretation: baseResult,
    });
    const tokensUsed = Number(vlmOut?.tokensUsed ?? 350);
    const vlmTarget = vlmOut?.targetSelector
      ? elements.find((e) => e.selector === vlmOut.targetSelector || e.id === vlmOut.targetSelector)
      : null;

    if (!vlmTarget) {
      return {
        ...baseResult,
        vlmCalls: 1,
        vlmTokensUsed: tokensUsed,
        source: 'vlm_interpret_hook',
        targetGrounding: null,
      };
    }

    return {
      ...baseResult,
      vlmCalls: 1,
      vlmTokensUsed: tokensUsed,
      source: 'vlm_interpret_hook',
      targetGrounding: {
        targetSelector: vlmTarget.selector,
        actionKind: actionKind || vlmOut.actionKind || vlmTarget.affordances[0] || 'click',
        actionParams: { ...(vlmOut.actionParams || {}), ...actionParams },
        confidence: Number(vlmOut.confidence ?? 0.9),
        expectedPostcondition: vlmOut.expectedPostcondition || null,
        actionDerivedFromUntrustedSignal: Boolean(vlmOut.actionDerivedFromUntrustedSignal),
        groundedBy: 'vlm_interpret_hook',
      },
    };
  }

  return baseResult;
}
