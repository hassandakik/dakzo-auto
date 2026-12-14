import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SimulationAdapter } from '../src/index.ts'

describe('simulated diagnostics', () => {
  it('requires connection and rejects scans after disconnect', async () => {
    const adapter = new SimulationAdapter()
    assert.equal(adapter.isConnected, false)
    await assert.rejects(adapter.scan(), /Connect the simulated adapter/)
    await adapter.connect()
    assert.equal(adapter.isConnected, true)
    await adapter.disconnect()
    assert.equal(adapter.isConnected, false)
    await assert.rejects(adapter.scan(), /Connect the simulated adapter/)
  })

  it('returns explicitly fictional data without claiming a vehicle identity', async () => {
    const adapter = new SimulationAdapter()
    await adapter.connect()
    const scan = await adapter.scan()
    assert.equal(scan.source, 'simulation')
    assert.equal(scan.scope, 'standard-obd-demo')
    assert.equal(scan.vehicle.vin, null)
    assert.match(scan.vehicle.displayName, /Demonstration/)
    assert.equal(scan.faults[0]?.code, 'DEMO-001')
    assert.match(scan.disclaimer, /No vehicle was connected or changed/)
    assert.ok(Number.isFinite(Date.parse(scan.capturedAt)))
    assert.ok(scan.readings.every(reading => Number.isFinite(reading.value) && reading.unit.length > 0))
  })

  it('gives each scan a separate identity and independent data objects', async () => {
    const adapter = new SimulationAdapter()
    await adapter.connect()
    const first = await adapter.scan()
    first.faults[0]!.description = 'Changed by consumer'
    first.readings[0]!.value = 9999
    const second = await adapter.scan()
    assert.notEqual(first.id, second.id)
    assert.equal(second.faults[0]?.description, 'Fictional finding for interface testing')
    assert.equal(second.readings[0]?.value, 820)
  })

  it('allows reconnecting without carrying over a previous scan', async () => {
    const adapter = new SimulationAdapter()
    await adapter.connect()
    const first = await adapter.scan()
    await adapter.disconnect()
    await adapter.connect()
    const second = await adapter.scan()
    assert.notEqual(first.id, second.id)
    assert.equal(second.source, 'simulation')
  })
})
