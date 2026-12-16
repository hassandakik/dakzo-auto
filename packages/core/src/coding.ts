export type CodingEvidenceStatus = 'planned' | 'documented' | 'simulation' | 'verified'

export interface CodingConfiguration {
  make: string
  model: string
  modelYear: number
  market: string
  module: string
  hardwareVersion: string
  softwareVersion: string
}

/** Evidence records supplied by a trusted reviewer, never by a client as authorization. */
export interface CodingSafeguardEvidence {
  operationReference: string
  review: {
    operationReference: string
    functionId: string
    verificationReference: string
    requesterReference: string
    approverReference: string
    reviewedAt: number
    expiresAt: number
    backupDigest: string
    recoveryDrillReference: string
  }
  backup: { operationReference: string; digest: string; validatedAt: number }
  recovery: {
    operationReference: string
    backupDigest: string
    drillReference: string
    status: 'passed' | 'failed' | 'simulated'
  }
}

export interface CodingEvidence {
  status: CodingEvidenceStatus
  functionId?: string
  verificationReference?: string
  requestedConfiguration?: CodingConfiguration
  verifiedConfiguration?: CodingConfiguration
  adapterSupported?: boolean
  requiredEquipmentPresent?: boolean
  authorizationAvailable?: boolean
  internetRequired?: boolean
  internetAvailable?: boolean
  safeguards?: CodingSafeguardEvidence
}

export type CodingAvailabilityReason =
  | 'unverified'
  | 'missing-evidence'
  | 'configuration-mismatch'
  | 'adapter-unavailable'
  | 'equipment-unconfirmed'
  | 'access-unavailable'
  | 'connectivity-unconfirmed'
  | 'internet-required'
  | 'review-unconfirmed'
  | 'backup-unconfirmed'
  | 'recovery-unconfirmed'
  | 'verified-configuration'

export interface CodingAvailability {
  available: boolean
  reason: CodingAvailabilityReason
  explanation: string
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function validConfiguration(value: CodingConfiguration | undefined): value is CodingConfiguration {
  if (!value || typeof value !== 'object') return false
  return (
    hasText(value.make) &&
    hasText(value.model) &&
    Number.isSafeInteger(value.modelYear) && value.modelYear > 0 &&
    hasText(value.market) &&
    hasText(value.module) &&
    hasText(value.hardwareVersion) &&
    hasText(value.softwareVersion)
  )
}

function unavailable(reason: CodingAvailabilityReason, explanation: string): CodingAvailability {
  return { available: false, reason, explanation }
}

/**
 * Catalog eligibility only. This neither authorizes nor executes a vehicle write.
 * A future executor must obtain trusted evidence and recheck vehicle conditions.
 */
export function evaluateCodingAvailability(evidence?: CodingEvidence | null, now = Date.now()): CodingAvailability {
  if (!evidence || evidence.status !== 'verified') {
    return unavailable('unverified', 'This function has not been verified on a vehicle configuration.')
  }
  if (!hasText(evidence.functionId) || !hasText(evidence.verificationReference)) {
    return unavailable('missing-evidence', 'A function identifier and verification reference are required.')
  }
  const requested = evidence.requestedConfiguration
  const verified = evidence.verifiedConfiguration
  if (!validConfiguration(requested) || !validConfiguration(verified)) {
    return unavailable('missing-evidence', 'Vehicle and control-module configuration evidence is incomplete.')
  }
  const fields: (keyof CodingConfiguration)[] = [
    'make', 'model', 'modelYear', 'market', 'module', 'hardwareVersion', 'softwareVersion',
  ]
  if (fields.some(field => requested[field] !== verified[field])) {
    return unavailable('configuration-mismatch', 'This vehicle and control-module configuration differs from the verified configuration.')
  }
  if (evidence.adapterSupported !== true) {
    return unavailable('adapter-unavailable', 'The required adapter support has not been confirmed.')
  }
  if (evidence.requiredEquipmentPresent !== true) {
    return unavailable('equipment-unconfirmed', 'The required installed equipment has not been confirmed.')
  }
  if (evidence.authorizationAvailable !== true) {
    return unavailable('access-unavailable', 'The required authorized access has not been confirmed.')
  }
  if (typeof evidence.internetRequired !== 'boolean') {
    return unavailable('connectivity-unconfirmed', 'The operation connectivity requirement has not been established.')
  }
  if (evidence.internetRequired && evidence.internetAvailable !== true) {
    return unavailable('internet-required', 'This operation requires an available internet connection.')
  }
  const proof = evidence.safeguards
  const review = proof?.review
  if (
    !proof || !review || !hasText(proof.operationReference) ||
    review.operationReference !== proof.operationReference ||
    review.functionId !== evidence.functionId ||
    review.verificationReference !== evidence.verificationReference ||
    !hasText(review.requesterReference) || !hasText(review.approverReference) ||
    review.requesterReference.trim() === review.approverReference.trim() ||
    !Number.isSafeInteger(now) || !Number.isSafeInteger(review.reviewedAt) ||
    review.reviewedAt <= 0 || review.reviewedAt > now ||
    !Number.isSafeInteger(review.expiresAt) || review.expiresAt <= now
  ) {
    return unavailable('review-unconfirmed', 'A current independent review bound to this operation is required.')
  }
  const backup = proof.backup
  if (
    !backup || backup.operationReference !== proof.operationReference ||
    typeof backup.digest !== 'string' || !/^[a-f0-9]{64}$/.test(backup.digest) ||
    backup.digest !== review.backupDigest || !Number.isSafeInteger(backup.validatedAt) ||
    backup.validatedAt <= 0 || backup.validatedAt > review.reviewedAt
  ) {
    return unavailable('backup-unconfirmed', 'A validated backup matching the review is required.')
  }
  const recovery = proof.recovery
  if (
    !recovery || recovery.operationReference !== proof.operationReference ||
    recovery.backupDigest !== backup.digest || recovery.status !== 'passed' ||
    !hasText(recovery.drillReference) || recovery.drillReference !== review.recoveryDrillReference
  ) {
    return unavailable('recovery-unconfirmed', 'A successful recovery drill linked to the reviewed backup is required.')
  }
  return {
    available: true,
    reason: 'verified-configuration',
    explanation: 'The catalog evidence matches this configuration. Execution requires a separately implemented and verified vehicle interface.',
  }
}
