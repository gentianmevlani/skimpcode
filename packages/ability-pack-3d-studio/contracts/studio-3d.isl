domain MeridianStudio3dAbilityPack {
  version: "1.0.0"

  entity Studio3DScope {
    id: UUID [primary, immutable]
    blueprintId: String [immutable]
    permissions {
      read: agent | owner
      propose: agent | owner
      publish: owner
      mutate_production: owner
    }
  }

  entity AbilityReceipt {
    id: UUID [primary, immutable]
    abilityId: String [immutable]
    inputHash: String [immutable]
    outputHash: String [immutable]
    tokensUsed: Int
    permissionScope: String [immutable]
  }

  behavior Studio3dBlueprint {
    input { brief: String }
    output { success: Boolean }
    preconditions {
      brief_or_product_present
    }
    postconditions {
      success implies {
        evidence_receipt_sealed
        dpr_capped_at_2
        reduced_motion_contract_present
        sir_manifest_present
      }
    }
    invariants {
      zero_llm_tokens_required
      no_external_state_mutation
      no_ai_slop_purple_blue_tokens
    }
  }

  behavior Studio3dScaffoldLanding {
    input { blueprintId: String }
    output { success: Boolean }
    preconditions {
      blueprint_present
    }
    postconditions {
      success implies {
        evidence_receipt_sealed
        gpu_dispose_hooks_present
        reduced_motion_css_present
      }
    }
    invariants {
      zero_llm_tokens_required
      no_external_state_mutation
      canvas_pointer_events_none
    }
  }

  behavior Studio3dAuditAntiSlop {
    input { html: String }
    output { success: Boolean }
    preconditions {
      landing_artifacts_present
    }
    postconditions {
      success implies {
        minimum_12_checks_evaluated
        evidence_receipt_sealed
      }
    }
    invariants {
      zero_llm_tokens_required
      no_external_state_mutation
    }
  }

  behavior Studio3dPerfBudget {
    input { sogsMb: Float }
    output { success: Boolean }
    preconditions {
      scene_metrics_valid_non_negative
    }
    postconditions {
      success implies {
        unit_invariants_verified
        evidence_receipt_sealed
      }
    }
    invariants {
      zero_llm_tokens_required
      no_external_state_mutation
      sogs_stream_ceiling_enforced
    }
  }

  behavior Studio3dVisualWitness {
    input { sceneId: String }
    output { success: Boolean }
    preconditions {
      scene_or_browser_observation_present
    }
    postconditions {
      success implies {
        b7_witness_verified_when_passed
        evidence_receipt_sealed
      }
    }
    invariants {
      zero_llm_tokens_required
      no_external_state_mutation
      dhash64_never_sole_proof
    }
  }

  behavior Studio3dShipGate {
    input { blueprintId: String }
    output { decision: String }
    preconditions {
      all_upstream_gates_present
    }
    postconditions {
      decision implies {
        sealed_decision_deterministic
        evidence_receipt_sealed
      }
    }
    invariants {
      zero_llm_tokens_required
      no_external_state_mutation
      fail_closed_on_slop_or_budget_or_witness
    }
  }
}
