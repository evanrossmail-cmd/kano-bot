// Validates the configuration the server would start with and prints it.
// Used by scripts/kano-service.sh before installing the service, and by the
// tests to prove the example config is valid. It holds no secrets: Kanto Bot's
// settings file never contains any.
import { config, paths } from './config.js';

console.log(JSON.stringify({
  ok: true,
  listen: `${config.host}:${config.port}`, publicUrl: config.publicUrl, hermesPort: config.hermesPort,
  timezone: config.timezone, locale: config.locale, currency: config.currency,
  maxConcurrentRuns: config.maxConcurrentRuns, logMaxMb: config.logMaxBytes / 1024 / 1024, testMode: config.testMode,
  home: paths.home, hermesHome: paths.hermesHome, hermesInstall: paths.hermesInstall,
}, null, 2));
if (config.host !== '127.0.0.1' && config.host !== 'localhost' && config.host !== '::1') {
  console.error('\nWarning: KANO_HOST is not a loopback address. Kanto Bot would accept connections from the network.\nKeep it on 127.0.0.1 and use Tailscale Serve for remote access (docs/OPERATIONS.md).');
}
