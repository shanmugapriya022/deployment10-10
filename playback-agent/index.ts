import fs from 'fs';
import path from 'path';
import { chromium, type Browser } from 'playwright-core';
import { AUTOMATIQA_ORIGINS, PLAYBACK_AGENT_PORT, PLAYBACK_AGENT_VERSION } from '../utils/playbackAgent';
import { createAgentApp } from './app';

const launchBrowser = async ({ headless }: { headless: boolean }): Promise<Browser> => {
  let lastError: any;
  for (const channel of ['chrome', 'msedge']) {
    try {
      return await chromium.launch({ channel, headless });
    } catch (error) {
      lastError = error;
    }
  }
  console.error(lastError);
  throw new Error('Google Chrome or Microsoft Edge could not be opened on this computer. Install Google Chrome and try again.');
};

let downloadedFrom = '';
try {
  downloadedFrom = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')).origin || '';
} catch { /* The built-in addresses are enough. */ }

// A lost page or a closed browser window must not stop the agent.
process.on('unhandledRejection', error => console.error('[Agent]', error));

createAgentApp([...AUTOMATIQA_ORIGINS, downloadedFrom].filter(Boolean), launchBrowser)
  .listen(PLAYBACK_AGENT_PORT, '127.0.0.1', (error?: any) => {
    if (error) {
      console.error(error.code === 'EADDRINUSE'
        ? 'The AutomatiQA agent is already running in another window. You can close this one.'
        : `The agent could not start: ${error.message}`);
      process.exit(1);
    }
    console.log(`AutomatiQA Playback Agent ${PLAYBACK_AGENT_VERSION} is ready.`);
    console.log('Keep this window open, go back to AutomatiQA and start the playback.');
  });
