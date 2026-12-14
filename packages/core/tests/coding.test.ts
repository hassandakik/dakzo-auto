import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { evaluateCodingAvailability } from '../src/index.ts'
import type { CodingConfiguration, CodingEvidence, CodingEvidenceStatus } from '../src/index.ts'

const configuration: CodingConfiguration = {
  make: 'Example',
  model: 'Sample vehicle',
  modelYear: 2019,
  market: 'Example market',
  module: 'Example module',
  hardwareVersion: 'example-hardware-1',
  softwareVersion: 'example-software-1',
}

// This fixture tests the catalog rules. It is not evidence for a real vehicle.
function verifiedEvidence(): CodingEvidence {
  return {
    status: 'verified',
    functionId: 'example-setting',
    verificationReference: 'unit-test-fixture-only',
    requestedConfiguration: { ...configuration },
    verifiedConfiguration: { ...configuration },
    adapterSupported: true,
    requiredEquipmentPresent: true,
    authorizationAvailable: true,
    internetRequired: false,
  }
}

describe('coding catalog eligibility', () => {
  it('never promotes planned, vendor-documented or simulated evidence to real availability', () => {
    for (const status of ['planned', 'documented', 'simulation'] as const) {
      const result = evaluateCodingAvailability({ ...verifiedEvidence(), status })
      assert.equal(result.available, false)
      assert.equal(result.reason, 'unverified')
    }
    assert.equal(evaluateCodingAvailability().available, false)
    assert.equal(evaluateCodingAvailability(null).available, false)
    assert.equal(evaluateCodingAvailability({
      ...verifiedEvidence(), status: 'unknown' as CodingEvidenceStatus,
    }).available, false)
  })

  it('rejects a verified label without supporting information', () => {
    const evidence = verifiedEvidence()
    delete evidence.verificationReference
    assert.equal(evaluateCodingAvailability(evidence).reason, 'missing-evidence')
    assert.equal(evaluateCodingAvailability({ status: 'verified' }).available, false)
  })

  it('requires the exact vehicle and module configuration for every field', () => {
    const fields: (keyof CodingConfiguration)[] = [
      'make', 'model', 'modelYear', 'market', 'module', 'hardwareVersion', 'softwareVersion',
    ]
    for (const field of fields) {
      const evidence = verifiedEvidence()
      const changed = { ...configuration }
      if (field === 'modelYear') changed.modelYear += 1
      else changed[field] = changed[field] + '-different'
      evidence.requestedConfiguration = changed
      const result = evaluateCodingAvailability(evidence)
      assert.equal(result.available, false, field)
      assert.equal(result.reason, 'configuration-mismatch', field)
    }
  })

  it('rejects incomplete configurations', () => {
    const evidence = verifiedEvidence()
    evidence.requestedConfiguration = { ...configuration, softwareVersion: '' }
    assert.equal(evaluateCodingAvailability(evidence).reason, 'missing-evidence')
  })

  it('requires explicit adapter, equipment and access confirmation', () => {
    for (const field of ['adapterSupported', 'requiredEquipmentPresent', 'authorizationAvailable'] as const) {
      for (const value of [false, undefined]) {
        const evidence = verifiedEvidence()
        evidence[field] = value
        assert.equal(evaluateCodingAvailability(evidence).available, false, field)
      }
    }
  })

  it('requires a known connectivity rule and internet when that rule requires it', () => {
    const unspecified = verifiedEvidence()
    delete unspecified.internetRequired
    assert.equal(evaluateCodingAvailability(unspecified).reason, 'connectivity-unconfirmed')
    const online = { ...verifiedEvidence(), internetRequired: true }
    assert.equal(evaluateCodingAvailability(online).reason, 'internet-required')
    assert.equal(evaluateCodingAvailability({ ...online, internetAvailable: false }).available, false)
    assert.equal(evaluateCodingAvailability({ ...online, internetAvailable: true }).available, true)
  })

  it('reports catalog eligibility only after all evidence matches', () => {
    const result = evaluateCodingAvailability(verifiedEvidence())
    assert.equal(result.available, true)
    assert.equal(result.reason, 'verified-configuration')
    assert.match(result.explanation, /separately implemented and verified vehicle interface/)
  })
})
