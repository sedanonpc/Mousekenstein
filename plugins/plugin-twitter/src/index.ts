import type { Plugin } from '@elizaos/core';
// Removed postAction import to disable automatic tweet posting
import { mentionAction, startMentionMonitoring } from './actions/mention.ts';
import { quoteAction, startQuoteTweetMonitoring } from './actions/quote.ts';
import { retweetAction, startRetweetMonitoring } from './actions/retweet.ts';
import { debugCacheAction, clearCacheAction, checkTweetAction } from './actions/debugCache.ts';

export const twitterPlugin: Plugin = {
  name: 'twitter',
  description: 'Twitter integration plugin for monitoring mentions, quote tweeting, and retweeting engaging content',
  actions: [mentionAction, quoteAction, retweetAction, debugCacheAction, clearCacheAction, checkTweetAction],
  evaluators: [],
  providers: []
};

// Start all monitoring when plugin is loaded
// This will be called when the plugin is imported
export function initializeQuoteMonitoring(runtime: any) {
  startMentionMonitoring(runtime);
  startQuoteTweetMonitoring(runtime);
  startRetweetMonitoring(runtime);
}

export default twitterPlugin;
