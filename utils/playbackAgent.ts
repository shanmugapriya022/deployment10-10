/** The playback agent runs on the tester's computer and opens a visible browser there. */

// Raise the version when testers must download the agent again.
// 2: checkbox/radio clicks that avoid links in labels, faster steps, OTP fix.
export const PLAYBACK_AGENT_VERSION = 2;
export const PLAYBACK_AGENT_PORT = 9335;
export const PLAYBACK_AGENT_URL = `http://127.0.0.1:${PLAYBACK_AGENT_PORT}`;

export const AUTOMATIQA_ORIGINS = [
  'https://automatiqaproduction-410621921692.asia-south1.run.app',
  'https://automatiqa-staging-410621921692.asia-south1.run.app'
];

export type PlaybackAgentState = 'connected' | 'outdated' | 'not_found';

export const readPlaybackAgentState = (status: any): PlaybackAgentState => {
  if (status?.name !== 'automatiqa-playback-agent') return 'not_found';
  return Number(status.version) >= PLAYBACK_AGENT_VERSION ? 'connected' : 'outdated';
};

export const findPlaybackAgent = async (): Promise<PlaybackAgentState> => {
  try {
    // Long enough to answer Chrome's "access devices on your local network" question.
    const response = await fetch(`${PLAYBACK_AGENT_URL}/status`, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
    return readPlaybackAgentState(await response.json());
  } catch {
    return 'not_found';
  }
};
