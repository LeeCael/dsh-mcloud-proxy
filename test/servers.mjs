// Test fixture launcher: prints {"proxyPort":..,"site":[{"mode":"header","port":..,"base":".."},...]} then waits.
import { startMockProxy, startMockSite } from './mock-servers.mjs';
const proxy = await startMockProxy();
const modes = (process.argv[2] || 'header').split(',');
const sites = [];
for (const mode of modes) {
  const s = await startMockSite({ mode });
  sites.push({ mode, port: s.port, base: s.base });
}
process.stdout.write(JSON.stringify({ proxyPort: proxy.port, sites }) + '\n');
process.on('SIGTERM', () => { process.exit(0); });
setInterval(() => {}, 1 << 30);
