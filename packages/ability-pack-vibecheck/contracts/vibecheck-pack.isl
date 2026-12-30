domain VibecheckAssuranceAbilityPack {
  version: "1.0.0"

  entity RepositoryScope {
    id: UUID [primary, immutable]
    repoRoot: String [immutable]
    treeFingerprint: String [immutable]
    permissions {
      read: agent | owner
      propose: agent | owner
      mutate_production: owner
      publish_release: owner
      waive_gate: owner
    }
  }

  entity AbilityReceipt {
    id: UUID [primary, immutable]
    abilityId: String [immutable]
    contractDigest: String [immutable]
    inputHash: String [immutable]
    outputHash: String [immutable]
    tokensUsed: Int
    permissionScope: String [immutable]
  }

  behavior VibecheckCodeGraph {
    input { repoRoot: String }
    output { success: Boolean }
    preconditions {
      repo_root_exists
      repo_root_readable_directory
    }
    postconditions {
      success implies {
        evidence_receipt_sealed
        zero_llm_tokens_used
        no_repo_mutation
      }
    }
    invariants {
      no_external_state_mutation
      no_model_invocation
      skips_node_modules_git_and_dist
    }
  }

  behavior VibecheckArchitectureRoutes {
    input { repoRoot: String }
    output { success: Boolean }
    preconditions {
      repo_root_exists
      repo_root_readable_directory
    }
    postconditions {
      success implies {
        evidence_receipt_sealed
        every_fact_carries_confirmed_or_inferred_status
        every_fact_has_file_line_evidence
      }
    }
    invariants {
      no_external_state_mutation
      no_model_invocation
    }
  }

  behavior VibecheckSecurityScan {
    input { repoRoot: String }
    output { success: Boolean }
    preconditions {
      repo_root_exists
      repo_root_readable_directory
    }
    postconditions {
      success implies {
        evidence_receipt_sealed
        findings_severity_ranked
        zero_llm_tokens_used
      }
    }
    invariants {
      no_external_state_mutation
      no_model_invocation
      offline_static_analysis_only
    }
  }

  behavior VibecheckImpactRadius {
    input { repoRoot: String }
    output { success: Boolean }
    preconditions {
      repo_or_graph_present
      target_paths_or_symbol_specified
    }
    postconditions {
      success implies {
        evidence_receipt_sealed
        transitive_reverse_imports_computed
        affected_routes_and_tests_identified
      }
    }
    invariants {
      no_external_state_mutation
      no_model_invocation
    }
  }

  behavior VibecheckRegressionDelta {
    input { repoRoot: String }
    output { success: Boolean }
    preconditions {
      repo_root_exists
      candidate_graph_and_scan_resolvable
    }
    postconditions {
      success implies {
        evidence_receipt_sealed
        new_defects_and_broken_contracts_flagged
        unverified_high_blast_radius_flagged
      }
    }
    invariants {
      no_external_state_mutation
      no_model_invocation
    }
  }

  behavior VibecheckReleaseReadiness {
    input { repoRoot: String }
    output { verdict: String }
    preconditions {
      repo_root_exists
      upstream_assurance_stages_resolvable
    }
    postconditions {
      verdict == "SHIP" or verdict == "NO_SHIP"
      critical_finding_or_broken_import_or_route_implies_no_ship
      evidence_receipt_sealed
      remediation_plan_attached
    }
    invariants {
      no_external_state_mutation
      no_model_invocation
      cannot_waive_security_gate_autonomously
    }
  }
}
