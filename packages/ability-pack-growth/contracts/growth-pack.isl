domain GrowthIntelligenceAbilityPack {
  version: "1.0.0"

  entity GrowthScope {
    id: UUID [primary, immutable]
    domain: String [immutable]
    permissions {
      read: agent | owner
      propose: agent | owner
      publish: owner
      outreach: owner
      mutate_production: owner
    }
  }

  entity EvidenceReceipt {
    id: UUID [primary, immutable]
    abilityId: String [immutable]
    inputHash: String [immutable]
    outputHash: String [immutable]
    tokensUsed: Int
    permissionScope: String [immutable]
  }

  behavior GrowthAudit {
    input { domain: String }
    output { success: Boolean }
    preconditions {
      scope_bound
      read_only_network_only
    }
    postconditions {
      success implies {
        evidence_receipt_sealed
        no_production_mutation
      }
    }
    invariants {
      zero_llm_tokens_required
      no_external_state_mutation
      refused_scope_unchanged
    }
  }

  behavior GrowthSearch {
    input { domain: String }
    output { success: Boolean }
    preconditions {
      scope_bound
      read_only_data_source
    }
    postconditions {
      success implies {
        ctr_calculations_deterministic
        evidence_receipt_sealed
      }
    }
    invariants {
      no_external_state_mutation
      inference_bounded_by_budget
    }
  }

  behavior GrowthClaims {
    input { domain: String }
    output { success: Boolean }
    preconditions {
      scope_bound
    }
    postconditions {
      success implies {
        every_verified_claim_has_sha256_evidence
        prohibited_claims_flagged
        evidence_receipt_sealed
      }
    }
    invariants {
      no_unverified_claim_marked_verified
      no_external_state_mutation
    }
  }

  behavior GrowthOpportunities {
    input { domain: String }
    output { success: Boolean }
    preconditions {
      scope_bound
      upstream_evidence_present
    }
    postconditions {
      success implies {
        every_opportunity_cites_evidence_id
        mutating_actions_marked_requires_approval
        evidence_receipt_sealed
      }
    }
    invariants {
      no_autonomous_publish_or_outreach
      inference_bounded_by_budget
    }
  }

  behavior GrowthReport {
    input { portfolio: String }
    output { success: Boolean }
    preconditions {
      scope_bound
    }
    postconditions {
      success implies {
        report_contains_sealed_receipts
        diff_computed_deterministically
        evidence_receipt_sealed
      }
    }
    invariants {
      no_fabricated_metrics
      no_external_state_mutation
    }
  }
}
