import { type Action, composeContext, elizaLogger, generateObjectDeprecated, type IAgentRuntime, type Memory, ModelClass, type State } from '@elizaos/core';
import { Scraper, SearchMode } from 'agent-twitter-client';
import { replyTemplate } from '../templates.ts';
import { isReplyContent, MentionData } from '../types.ts';
import { getAuthenticatedScraper, clearTwitterSession } from './post.ts';

const MENTION_CHECK_INTERVAL = 5 * 60 * 1000; // 5 minutes
const PROCESSED_MENTIONS_CACHE = new Set<string>();

async function composeReply(
  runtime: IAgentRuntime, 
  mention: MentionData, 
  state?: State
): Promise<string> {
  try {
    const context = composeContext({ 
      state, 
      template: replyTemplate.replace('{{originalAuthor}}', mention.author)
                               .replace('{{originalTweet}}', mention.text)
                               .replace('{{originalTweetUrl}}', mention.url)
    });

    const replyContentObject = await generateObjectDeprecated({
      runtime,
      context,
      modelClass: ModelClass.SMALL
    });

    if (!isReplyContent(replyContentObject.object)) {
      elizaLogger.error('Invalid reply content:', replyContentObject.object);
      return '';
    }

    let trimmedContent = replyContentObject.object.text.trim();

    // Ensure reply is within character limit
    if (trimmedContent.length > 240) {
      trimmedContent = trimmedContent.substring(0, 237) + '...';
    }

    return trimmedContent;
  } catch (error) {
    elizaLogger.error('Error composing reply:', error);
    throw error;
  }
}

async function searchForMentions(scraper: Scraper, username: string): Promise<MentionData[]> {
  try {
    const mentions: MentionData[] = [];
    const searchQuery = `@${username}`;
    
    elizaLogger.log(`Searching for mentions: ${searchQuery}`);
    
    const tweets = scraper.searchTweets(searchQuery, 20, SearchMode.Latest);
    
    for await (const tweet of tweets) {
      // Skip if we've already processed this mention
      if (PROCESSED_MENTIONS_CACHE.has(tweet.id)) {
        continue;
      }

      // Skip our own tweets
      if (tweet.username?.toLowerCase() === username.toLowerCase()) {
        continue;
      }

      // Add to mentions list
      mentions.push({
        tweetId: tweet.id,
        author: tweet.username || 'unknown',
        text: tweet.text || '',
        url: `https://twitter.com/${tweet.username}/status/${tweet.id}`,
        timestamp: tweet.timeParsed?.toISOString() || new Date().toISOString()
      });

      // Mark as processed
      PROCESSED_MENTIONS_CACHE.add(tweet.id);
    }

    elizaLogger.log(`Found ${mentions.length} new mentions`);
    return mentions;
  } catch (error) {
    elizaLogger.error('Error searching for mentions:', error);
    return [];
  }
}

async function replyToMention(
  runtime: IAgentRuntime, 
  scraper: Scraper, 
  mention: MentionData,
  replyText: string
): Promise<boolean> {
  try {
    elizaLogger.log(`Replying to mention from @${mention.author}: "${replyText}"`);

    // Check for dry run mode
    if (process.env.TWITTER_DRY_RUN && process.env.TWITTER_DRY_RUN.toLowerCase() === 'true') {
      elizaLogger.info(`Dry run: would have replied to @${mention.author} with: ${replyText}`);
      return true;
    }

    // Send reply to the original tweet
    const result = await scraper.sendTweet(replyText, mention.tweetId);
    const body = await result.json();

    if (body.errors) {
      const error = body.errors[0];
      elizaLogger.error(`Twitter API error (${error.code}): ${error.message}`);
      return false;
    }

    elizaLogger.log(`Successfully replied to @${mention.author}`);
    return true;
  } catch (error) {
    elizaLogger.error('Error replying to mention:', error);
    
    // Clear session if authentication error
    if (error.message.includes('auth') || error.message.includes('401')) {
      elizaLogger.warn('Authentication error detected, clearing session cache');
      clearTwitterSession();
    }
    
    return false;
  }
}

async function processMentions(runtime: IAgentRuntime): Promise<void> {
  try {
    const username = runtime.getSetting('TWITTER_USERNAME');
    if (!username) {
      elizaLogger.error('Twitter username not configured');
      return;
    }

    const scraper = await getAuthenticatedScraper(runtime);
    const mentions = await searchForMentions(scraper, username);

    for (const mention of mentions) {
      try {
        const replyText = await composeReply(runtime, mention);
        if (replyText) {
          await replyToMention(runtime, scraper, mention, replyText);
          
          // Add delay between replies to avoid rate limiting
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      } catch (error) {
        elizaLogger.error(`Error processing mention from @${mention.author}:`, error);
      }
    }
  } catch (error) {
    elizaLogger.error('Error in mention processing:', error);
  }
}

export const mentionAction: Action = {
  name: 'MONITOR_MENTIONS',
  similes: ['CHECK_MENTIONS', 'REPLY_TO_MENTIONS', 'MENTION_MONITORING'],
  description: 'Monitor for mentions and automatically reply to followers',
  validate: async (
    runtime: IAgentRuntime,
    _message: Memory,
    _state?: State
  ) => {
    const username = runtime.getSetting('TWITTER_USERNAME');
    const password = runtime.getSetting('TWITTER_PASSWORD');
    const hasCredentials = !!username && !!password;
    
    elizaLogger.log(`Mention monitoring validation - Has credentials: ${hasCredentials}`);
    return hasCredentials;
  },
  handler: async (runtime: IAgentRuntime, message: Memory, state?: State): Promise<boolean> => {
    try {
      elizaLogger.log('Starting mention monitoring...');
      
      // Start mention monitoring loop
      const monitorMentions = async () => {
        while (true) {
          await processMentions(runtime);
          await new Promise(resolve => setTimeout(resolve, MENTION_CHECK_INTERVAL));
        }
      };

      // Start monitoring in background (non-blocking)
      monitorMentions().catch(error => {
        elizaLogger.error('Mention monitoring loop error:', error);
      });

      return true;
    } catch (error) {
      elizaLogger.error('Error starting mention monitoring:', error);
      return false;
    }
  },
  examples: [
    [
      { user: '{{user1}}', content: { text: 'Start monitoring mentions' } },
      { user: '{{agentName}}', content: { text: "I'll start monitoring for mentions and reply to followers automatically!", action: 'MONITOR_MENTIONS' } }
    ],
    [
      { user: '{{user1}}', content: { text: 'Check for new mentions' } },
      { user: '{{agentName}}', content: { text: "Checking for new mentions and preparing replies...", action: 'MONITOR_MENTIONS' } }
    ]
  ]
};

// Automatic mention monitoring variables
let mentionInterval: NodeJS.Timeout | null = null;

/**
 * Main mention monitoring function for automatic background monitoring
 */
async function monitorMentions(runtime: IAgentRuntime): Promise<void> {
  try {
    elizaLogger.log('🔄 Starting mention monitoring cycle...');
    await processMentions(runtime);
  } catch (error) {
    elizaLogger.error('Error in mention monitoring:', error);
  }
}

/**
 * Start mention monitoring background process
 */
export function startMentionMonitoring(runtime: IAgentRuntime): void {
  if (mentionInterval) {
    elizaLogger.log('Mention monitoring already running');
    return;
  }

  elizaLogger.log('🚀 Starting automatic mention monitoring...');
  elizaLogger.log(`⏰ Will check for mentions every ${MENTION_CHECK_INTERVAL / (60 * 1000)} minutes`);
  
  // Run immediately, then on interval
  monitorMentions(runtime);
  
  mentionInterval = setInterval(() => {
    monitorMentions(runtime);
  }, MENTION_CHECK_INTERVAL);
}

/**
 * Stop mention monitoring background process
 */
export function stopMentionMonitoring(): void {
  if (mentionInterval) {
    clearInterval(mentionInterval);
    mentionInterval = null;
    elizaLogger.log('🛑 Mention monitoring stopped');
  }
} 