import { createServer } from 'node:http';
import { SimulationAdapter } from '@dakzo/core';

export function createApiServer() {
  return createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const path = request.url?.split('?')[0];
    const send = (status: number, data: unknown) => {
      response.statusCode = status;
      response.end(JSON.stringify(data));
    };
    if (request.method === 'GET' && path === '/health') {
      send(200, {
        service: 'dakzo-auto-api',
        version: '0.1.0',
        mode: 'development',
        realVehicleCommands: false,
        synchronizationImplemented: false,
      });
      return;
    }
    if (request.method === 'GET' && path === '/api/v1/capabilities') {
      send(200, {
        source: 'development-catalog',
        supportedLocales: ['en', 'ar', 'fr'],
        currency: 'USD',
        vehicleYearTarget: { from: 2013, to: 2027 },
        verifiedVehicleConfigurations: [],
        realVehicleCommands: false,
        available: ['simulated-diagnostics'],
        planned: ['bluetooth-connection', 'vehicle-diagnostics', 'verified-coding', 'garage-synchronization'],
      });
      return;
    }
    if (request.method === 'POST' && path === '/api/v1/demo/scan') {
      const adapter = new SimulationAdapter();
      try {
        await adapter.connect();
        const scan = await adapter.scan();
        send(200, scan);
      } catch {
        send(500, { error: 'simulation_failed' });
      } finally {
        await adapter.disconnect();
      }
      return;
    }
    send(404, { error: 'route_not_implemented' });
  });
}
