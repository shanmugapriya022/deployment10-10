import express from 'express';
import type { Browser } from 'playwright';
import { registerPlaybackRoutes } from '../services/playbackEngine';
import { PLAYBACK_AGENT_PORT, PLAYBACK_AGENT_VERSION } from '../utils/playbackAgent';

/** Only AutomatiQA pages may use the agent: it controls a browser on this computer. */
export function createAgentApp(allowedOrigins: string[], launchBrowser: (options: { headless: boolean }) => Promise<Browser>, port = PLAYBACK_AGENT_PORT) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    // The Host check stops a foreign website whose name was pointed at this computer.
    const origin = req.get('origin') || '';
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.get('host') || '') || !allowedOrigins.includes(origin)) {
      return res.status(403).json({ error: 'Only AutomatiQA pages can use this agent.' });
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    if (req.method !== 'OPTIONS') return next();
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    res.status(204).end();
  });
  app.use(express.json({ limit: '100mb' }));
  app.get('/status', (_req, res) => {
    res.json({ name: 'automatiqa-playback-agent', version: PLAYBACK_AGENT_VERSION });
  });
  registerPlaybackRoutes(app, { launchBrowser, hasScreen: true, keepBrowserIdentity: true });
  return app;
}
