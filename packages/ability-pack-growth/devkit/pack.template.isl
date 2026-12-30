domain ExampleAbilityPack {
  version: "1.0.0"

  entity PackScope {
    id: UUID [primary, immutable]
    target: String [immutable]
    permissions {
      read: agent | owner
      propose: agent | owner
      publish: owner
      mutate_production: owner
    }
  }

  behavior InspectTarget {
    input { target: String }
    output { success: Boolean }
    preconditions {
      scope_bound
      read_only_access_only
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
    }
  }
}
