import type { PlaybackSummary } from './playbackEngine';
import { sendSlackCustomMessage } from './slackService';

/** Sends the playback result to the project's Slack channel, if one is connected. */
export function notifyPlaybackFinished({ slackConfig, projectName, url, totalSteps, passedCount, skippedCount, failedStep, error }: PlaybackSummary) {
  if (!slackConfig?.enabled || !(slackConfig.webhookUrl || slackConfig.botToken)) return;
  const passed = !failedStep;
  const name = projectName || 'AutomatiQA Project';
  sendSlackCustomMessage(slackConfig, {
    channel: slackConfig.channelName || '#qa-automation',
    text: passed
      ? `*Playback Report*: ${name}\n• Result: *PASSED* (${passedCount}/${totalSteps} steps passed)\n• Target URL: ${url}`
      : `*Playback Alert*: ${name} — *RUN FAILED*\n• Result: *FAILED* at step ${failedStep}/${totalSteps}: ${error || 'Execution failed'}\n• Passed: ${passedCount} | Failed: 1 | Skipped: ${skippedCount}\n• Target URL: ${url}`,
    attachments: [{
      color: passed ? '#10b981' : '#ef4444',
      title: passed ? 'Automated Playback Run: PASSED' : `Automated Playback Run: FAILED at Step ${failedStep}`,
      fields: [
        { title: 'Status', value: passed ? 'PASSED' : 'FAILED', short: true },
        { title: 'Passed / Total', value: `${passedCount} / ${totalSteps}`, short: true },
        { title: 'Failed Step', value: passed ? 'None' : `Step ${failedStep}: ${error}`, short: false },
        { title: 'Skipped Steps', value: `${skippedCount}`, short: true },
        { title: 'Final URL', value: url, short: true }
      ]
    }]
  }).catch((slackError: any) => console.warn('[Playback Engine] Slack alert notification error:', slackError));
}
