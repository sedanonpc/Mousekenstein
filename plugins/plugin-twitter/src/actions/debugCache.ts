import { type Action, elizaLogger, type IAgentRuntime } from '@elizaos/core';
import { getProcessedCount, getRecentProcessedTweets, clearProcessedCache, isAlreadyProcessed } from '../utils/tweetCache.ts';

export const debugCacheAction: Action = {
  name: 'DEBUG_TWEET_CACHE',
  similes: ['DEBUG_CACHE', 'CACHE_STATUS', 'SHOW_PROCESSED'],
  description: 'Debug the processed tweets cache to check for duplicates and recent activity',
  validate: async (runtime, _message, _state) => {
    return true; // Always available for debugging
  },
  handler: async (runtime, message, state) => {
    try {
      elizaLogger.log('🔍 DEBUG: Checking tweet cache status...');
      
      const totalCount = getProcessedCount();
      const recentTweets = getRecentProcessedTweets(20);
      
      elizaLogger.log(`📊 Cache Status: ${totalCount} total processed tweets`);
      
      if (recentTweets.length === 0) {
        elizaLogger.log('📭 No processed tweets found in cache');
        return true;
      }
      
      elizaLogger.log(`📋 Last ${recentTweets.length} processed tweets:`);
      
      recentTweets.forEach((record, index) => {
        const timeAgo = Math.round((Date.now() - record.timestamp) / (60 * 1000)); // minutes ago
        elizaLogger.log(`  ${index + 1}. ID: ${record.id} | Action: ${record.action} | ${timeAgo}min ago`);
        if (record.url) {
          elizaLogger.log(`     URL: ${record.url}`);
        }
      });
      
      // Check for duplicates in recent tweets
      const tweetIds = recentTweets.map(t => t.id);
      const duplicateIds = tweetIds.filter((id, index) => tweetIds.indexOf(id) !== index);
      
      if (duplicateIds.length > 0) {
        elizaLogger.warn(`🚨 DUPLICATES DETECTED in cache: ${duplicateIds.join(', ')}`);
      } else {
        elizaLogger.log(`✅ No duplicates found in recent tweets`);
      }
      
      return true;
    } catch (error) {
      elizaLogger.error('Error debugging tweet cache:', error);
      return false;
    }
  },
  examples: [
    [
      {
        user: '{{user1}}',
        content: { text: 'debug tweet cache' },
      },
      {
        user: '{{agentName}}',
        content: { text: 'Checking processed tweets cache for duplicates and recent activity...' },
      },
    ],
    [
      {
        user: '{{user1}}',
        content: { text: 'show processed tweets' },
      },
      {
        user: '{{agentName}}',
        content: { text: 'Displaying recent tweet processing history...' },
      },
    ],
  ],
};

export const clearCacheAction: Action = {
  name: 'CLEAR_TWEET_CACHE',
  similes: ['CLEAR_CACHE', 'RESET_PROCESSED'],
  description: 'Clear the processed tweets cache (use with caution)',
  validate: async (runtime, _message, _state) => {
    return true;
  },
  handler: async (runtime, message, state) => {
    try {
      elizaLogger.log('🗑️ CLEARING tweet cache...');
      clearProcessedCache();
      elizaLogger.log('✅ Tweet cache cleared - all tweets will be eligible for processing again');
      return true;
    } catch (error) {
      elizaLogger.error('Error clearing tweet cache:', error);
      return false;
    }
  },
  examples: [
    [
      {
        user: '{{user1}}',
        content: { text: 'clear tweet cache' },
      },
      {
        user: '{{agentName}}',
        content: { text: 'Clearing processed tweets cache...' },
      },
    ],
  ],
};

export const checkTweetAction: Action = {
  name: 'CHECK_TWEET_PROCESSED',
  similes: ['CHECK_TWEET', 'IS_PROCESSED'],
  description: 'Check if a specific tweet ID has been processed',
  validate: async (runtime, _message, _state) => {
    return true;
  },
  handler: async (runtime, message, state) => {
    try {
      // Extract tweet ID from message - look for patterns like:
      // "check 1942183466713440402"
      // "is 1942183466713440402 processed"
      // "check https://x.com/user/status/1942183466713440402"
      
      const text = message.content.text.toLowerCase();
      elizaLogger.log(`🔍 CHECKING TWEET: Parsing message "${text}"`);
      
      // Try to extract tweet ID from URL pattern
      const urlMatch = text.match(/(?:twitter\.com|x\.com)\/\w+\/status\/(\d+)/);
      if (urlMatch) {
        const tweetId = urlMatch[1];
        elizaLogger.log(`🔍 EXTRACTED FROM URL: Tweet ID ${tweetId}`);
        const isProcessed = isAlreadyProcessed(tweetId);
        elizaLogger.log(`✅ RESULT: Tweet ${tweetId} is ${isProcessed ? 'PROCESSED' : 'NOT PROCESSED'}`);
        return true;
      }
      
      // Try to extract bare tweet ID from text
      const idMatch = text.match(/\b(\d{15,20})\b/);
      if (idMatch) {
        const tweetId = idMatch[1];
        elizaLogger.log(`🔍 EXTRACTED ID: Tweet ID ${tweetId}`);
        const isProcessed = isAlreadyProcessed(tweetId);
        elizaLogger.log(`✅ RESULT: Tweet ${tweetId} is ${isProcessed ? 'PROCESSED' : 'NOT PROCESSED'}`);
        return true;
      }
      
      elizaLogger.log('❌ No tweet ID found in message. Try: "check 1942183466713440402" or "check https://x.com/user/status/1942183466713440402"');
      return false;
    } catch (error) {
      elizaLogger.error('Error checking tweet:', error);
      return false;
    }
  },
  examples: [
    [
      {
        user: '{{user1}}',
        content: { text: 'check 1942183466713440402' },
      },
      {
        user: '{{agentName}}',
        content: { text: 'Checking if tweet 1942183466713440402 has been processed...' },
      },
    ],
    [
      {
        user: '{{user1}}',
        content: { text: 'check https://x.com/autosport/status/1942183466713440402' },
      },
      {
        user: '{{agentName}}',
        content: { text: 'Checking if that tweet has been processed...' },
      },
    ],
  ],
}; 