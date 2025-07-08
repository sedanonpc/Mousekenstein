import type { Plugin } from '@elizaos/core';
import { postAction } from './actions/post.ts';
import { mentionAction } from './actions/mention.ts';
import { quoteAction, startQuoteTweetMonitoring } from './actions/quote.ts';
import { retweetAction, startRetweetMonitoring } from './actions/retweet.ts';
import { debugCacheAction, clearCacheAction, checkTweetAction } from './actions/debugCache.ts';

export const twitterPlugin: Plugin = {
  name: 'twitter',
  description: 'Twitter integration plugin for posting tweets, monitoring mentions, quote tweeting, and retweeting engaging content',
  actions: [postAction, mentionAction, quoteAction, retweetAction, debugCacheAction, clearCacheAction, checkTweetAction],
  evaluators: [],
  providers: []
};

// Start both quote tweet and retweet monitoring when plugin is loaded
// This will be called when the plugin is imported
export function initializeQuoteMonitoring(runtime: any) {
  startQuoteTweetMonitoring(runtime);
  startRetweetMonitoring(runtime);
}

export default twitterPlugin;
