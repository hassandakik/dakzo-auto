export interface DiagnosticFault {
  code: string
  description: string
  status: 'stored' | 'pending'
}

export interface DiagnosticReading {
  id: string
  label: string
  value: number
  unit: string
}

export interface DiagnosticScan {
  id: string
  source: 'simulation'
  capturedAt: string
  vehicle: {
    id: string
    displayName: string
    modelYear: number
    vin: null
  }
  scope: 'standard-obd-demo'
  faults: DiagnosticFault[]
  readings: DiagnosticReading[]
  disclaimer: string
}

/** Initial application boundary. The only implementation is a local simulator. */
export interface DiagnosticAdapter {
  readonly isConnected: boolean
  connect(): Promise<void>
  disconnect(): Promise<void>
  scan(): Promise<DiagnosticScan>
}

let scanSequence = 0

/** Generates fictional readings. This class has no vehicle or Bluetooth connection. */
export class SimulationAdapter implements DiagnosticAdapter {
  private connected = false

  get isConnected(): boolean {
    return this.connected
  }

  async connect(): Promise<void> {
    this.connected = true
  }

  async disconnect(): Promise<void> {
    this.connected = false
  }

  async scan(): Promise<DiagnosticScan> {
    if (!this.connected) {
      throw new Error('Connect the simulated adapter before scanning')
    }
    const capturedAt = new Date().toISOString()
    scanSequence += 1
    return {
      id: `simulation-${capturedAt}-${scanSequence}`,
      source: 'simulation',
      capturedAt,
      vehicle: {
        id: 'demo-vehicle',
        displayName: 'Demonstration vehicle',
        modelYear: 2019,
        vin: null,
      },
      scope: 'standard-obd-demo',
      faults: [
        {
          code: 'DEMO-001',
          description: 'Fictional finding for interface testing',
          status: 'stored',
        },
      ],
      readings: [
        { id: 'engine-speed', label: 'Engine speed', value: 820, unit: 'rpm' },
        { id: 'coolant-temperature', label: 'Coolant temperature', value: 89, unit: '°C' },
      ],
      disclaimer: 'Simulated data for interface testing. No vehicle was connected or changed.',
    }
  }
}
