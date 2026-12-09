import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';

const NODE_URL = 'https://nodejs.org/dist/v22.23.5/win-x64/node.exe';
const NODE_SHA256 = '247e9693d316da9857e44990e5e11709f596f18112251b8026ec6eed80bdf38a';

const WINDOWS_START = `@echo off
setlocal
title AutomatiQA Playback Agent
cd /d "%~dp0"
if not exist "agent.cjs" (
  echo Please extract the ZIP file first: right-click it and choose "Extract All".
  pause
  exit /b 1
)
if exist "node.exe" goto own
node -e "process.exit(+process.versions.node.split('.')[0] >= 18 ? 0 : 1)" >nul 2>nul
if not errorlevel 1 goto run
echo First start: downloading Node.js (about 85 MB). Please wait...
curl.exe -fL -o node.download "${NODE_URL}"
if errorlevel 1 goto failed
certutil -hashfile node.download SHA256 | findstr /i "${NODE_SHA256}" >nul
if errorlevel 1 goto failed
ren node.download node.exe
:own
"%~dp0node.exe" agent.cjs
pause
exit /b
:run
node agent.cjs
pause
exit /b
:failed
del node.download 2>nul
echo Node.js could not be downloaded. Install it from https://nodejs.org and start this file again.
pause
exit /b 1
`;

const UNIX_START = `#!/bin/sh
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "Install Node.js from https://nodejs.org and start this file again."; exit 1; }
exec node agent.cjs
`;

const README = `AutomatiQA Playback Agent
=========================

Windows
1. Right-click the ZIP file and choose "Extract All".
2. Open the folder and double-click "Start AutomatiQA Agent.bat".
   If Windows shows a warning, click "More info", then "Run anyway".
3. Keep the black window open and go back to AutomatiQA.

Mac and Linux
1. Install Node.js from https://nodejs.org
2. Extract the ZIP file, open a terminal in the folder and run: sh start-agent.sh

Google Chrome or Microsoft Edge must be installed.
If Chrome asks to allow access to your local network or to apps on this device, click "Allow".
`;

/** playwright-core without the trace viewer and type files, which the agent does not use. */
const addPlaywright = (zip: JSZip, folder: string, target: string) => {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const source = path.join(folder, entry.name);
    const name = `${target}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!['types', 'vite', 'bin', '.local-browsers'].includes(entry.name)) addPlaywright(zip, source, name);
    } else if (!entry.name.endsWith('.d.ts')) {
      zip.file(name, fs.readFileSync(source));
    }
  }
};

let base: Promise<Buffer> | null = null;
const buildBase = async () => {
  const zip = new JSZip();
  zip.file('agent.cjs', fs.readFileSync(path.join(process.cwd(), 'dist', 'playback-agent.cjs')));
  zip.file('Start AutomatiQA Agent.bat', WINDOWS_START.replace(/\n/g, '\r\n'));
  zip.file('start-agent.sh', UNIX_START);
  zip.file('README.txt', README.replace(/\n/g, '\r\n'));
  addPlaywright(zip, path.join(process.cwd(), 'node_modules', 'playwright-core'), 'node_modules/playwright-core');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
};

/** The download always contains the playback engine of this server version. */
export async function buildPlaybackAgentZip(origin: string): Promise<Buffer> {
  base ||= buildBase().catch(error => { base = null; throw error; });
  const zip = await JSZip.loadAsync(await base);
  zip.file('config.json', JSON.stringify({ origin }));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
