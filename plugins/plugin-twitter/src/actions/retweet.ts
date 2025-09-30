import { type Action, elizaLogger, type IAgentRuntime, type Memory, type State } from '@elizaos/core';
import { getAuthenticatedScraper } from './post.ts';
import { Scraper } from 'agent-twitter-client';
import { isAlreadyProcessed, markAsProcessed } from '../utils/tweetCache.ts';
import { acquireExecutionLock, releaseExecutionLock } from '../utils/executionLock.ts';
import { writeFileSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';

// Retweet interval - every 24 hours (1x per day)
const RETWEET_INTERVAL = 24 * 60 * 60 * 1000; // 24 hours
let retweetInterval: NodeJS.Timeout | null = null;
let lastRetweetTime = 0;

// Persistent timing file
const RETWEET_TIMING_FILE = join(process.cwd(), 'retweet-timing.json');

// Using shared cache from tweetCache.ts to coordinate with quote system

// Higher engagement threshold for retweets (lowered to 0 for testing)
const MIN_RETWEET_ENGAGEMENT_SCORE = 0;

// Maximum age for tweets to retweet (extended to 72 hours for testing)
const MAX_RETWEET_AGE_HOURS = 72;

// Rate limiting and timeout configuration
const REQUEST_TIMEOUT_MS = 30000; // 30 seconds timeout
const RATE_LIMIT_DELAY_MS = 20000; // 2 seconds between requests
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_DELAY_BASE_MS = 5000; // 5 seconds base delay for retries

// Target users to monitor for retweet-worthy content (same as quotes but can be different)
const RETWEET_TARGET_USERS = [
  'autosport', // F1 news
  'F1BigData', // F1 analytics  
  'ESPNF1', // ESPN F1
  'agent_daredevil', // Your account
  // Add more high-value accounts for retweeting
];

/**
 * Persistent timing data structure
 */
interface RetweetTiming {
  lastRetweetTime: number;
  timestamp: number;
}

/**
 * Save retweet timing to persistent storage
 */
function saveRetweetTiming(time: number): void {
  try {
    const timingData: RetweetTiming = {
      lastRetweetTime: time,
      timestamp: Date.now()
    };
    writeFileSync(RETWEET_TIMING_FILE, JSON.stringify(timingData, null, 2));
    elizaLogger.log(`💾 Retweet timing saved: ${new Date(time).toISOString()}`);
  } catch (error) {
    elizaLogger.error('❌ Failed to save retweet timing:', error);
  }
}

/**
 * Load retweet timing from persistent storage
 */
function loadRetweetTiming(): number {
  try {
    if (!existsSync(RETWEET_TIMING_FILE)) {
      elizaLogger.log('📂 No existing retweet timing file found, starting fresh');
      return 0;
    }

    const timingData: RetweetTiming = JSON.parse(readFileSync(RETWEET_TIMING_FILE, 'utf-8'));
    const timeSinceLastRetweet = Date.now() - timingData.lastRetweetTime;
    
    elizaLogger.log(`📂 Loaded retweet timing: ${new Date(timingData.lastRetweetTime).toISOString()}`);
    elizaLogger.log(`⏰ Time since last retweet: ${Math.round(timeSinceLastRetweet / (60 * 60 * 1000))} hours`);
    
    return timingData.lastRetweetTime;
  } catch (error) {
    elizaLogger.error('❌ Failed to load retweet timing:', error);
    return 0;
  }
}

/**
 * Timeout wrapper for async operations
 */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  const timeoutPromise = new Promise<T>((_, reject) => {
    setTimeout(() => reject(new Error(`Operation timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  
  return Promise.race([promise, timeoutPromise]);
}

/**
 * Retry function with exponential backoff
 */
async function withRetry<T>(
  operation: () => Promise<T>, 
  maxAttempts: number = MAX_RETRY_ATTEMPTS,
  baseDelayMs: number = RETRY_DELAY_BASE_MS
): Promise<T> {
  let lastError: Error;
  
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error as Error;
      
      // Check if it's a rate limit error
      const isRateLimit = error.message.includes('rate limit') || 
                         error.message.includes('429') || 
                         error.message.includes('Too Many Requests');
      
      if (isRateLimit) {
        elizaLogger.warn(`Rate limit hit on attempt ${attempt}, backing off...`);
      } else {
        elizaLogger.warn(`Attempt ${attempt} failed:`, error.message);
      }
      
      // Don't retry on the last attempt
      if (attempt === maxAttempts) {
        throw lastError;
      }
      
      // Exponential backoff with jitter
      const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
      const jitter = Math.random() * 1000; // Add up to 1 second of jitter
      const totalDelay = delayMs + jitter;
      
      elizaLogger.log(`Retrying in ${Math.round(totalDelay / 1000)}s...`);
      await new Promise(resolve => setTimeout(resolve, totalDelay));
    }
  }
  
  throw lastError;
}

/**
 * Safe tweet fetching with timeout and retry
 */
async function safeFetchTweets(
  scraper: Scraper, 
  username: string, 
  count: number
): Promise<any[]> {
  const operation = async () => {
    const tweetsGenerator = scraper.getTweets(username, count);
    const tweets: any[] = [];
    
    for await (const tweet of tweetsGenerator) {
      tweets.push(tweet);
      if (tweets.length >= count) break;
    }
    
    return tweets;
  };
  
  return withRetry(async () => {
    return await withTimeout(operation(), REQUEST_TIMEOUT_MS);
  });
}

/**
 * Calculate engagement score for a tweet
 */
function calculateEngagementScore(likes: number, retweets: number, replies: number): number {
  return likes + (retweets * 3) + (replies * 2);
}

/**
 * Send a retweet by posting just the tweet URL (Twitter converts this to native retweet)
 */
async function sendRetweet(scraper: Scraper, tweetUrl: string): Promise<boolean> {
  try {
    elizaLogger.log(`Attempting to retweet: ${tweetUrl}`);
    
    // Post just the URL - Twitter automatically converts this to a native retweet
    const result = await scraper.sendTweet(tweetUrl);
    const body = await result.json();
    
    if (body.errors) {
      elizaLogger.error('Twitter API error during retweet:', body.errors[0]);
      return false;
    }
    
    const success = !!body?.data?.create_tweet?.tweet_results?.result;
    if (success) {
      elizaLogger.log('✅ Retweet posted successfully');
    } else {
      elizaLogger.error('❌ Retweet failed - no result in response');
    }
    
    return success;
  } catch (error) {
    elizaLogger.error('Error sending retweet:', error);
    return false;
  }
}

/**
 * Get retweet candidates from target users
 */
async function getTargetUserRetweetCandidates(scraper: Scraper): Promise<any[]> {
  try {
    elizaLogger.log(`Fetching retweet candidates from ${RETWEET_TARGET_USERS.length} target users...`);
    
    const candidateTweets: any[] = [];
    const now = Date.now();
    const maxAge = MAX_RETWEET_AGE_HOURS * 60 * 60 * 1000;

    // Get tweets from each target user
    for (const username of RETWEET_TARGET_USERS) {
      try {
        elizaLogger.log(`Fetching tweets from @${username}...`);
        
        // Use safe fetch with timeout and retry
        const userTweets = await safeFetchTweets(scraper, username, 10);
        
        elizaLogger.log(`Retrieved ${userTweets.length} tweets from @${username}`);

        for (const tweet of userTweets) {
          elizaLogger.log(`📋 Processing retweet candidate from @${username}: "${tweet.text?.substring(0, 50)}..."`);
          
          // Skip if already processed
          if (isAlreadyProcessed(tweet.id)) {
            elizaLogger.log(`⏭️ Skipping already processed retweet ${tweet.id}`);
            continue;
          }
          
          // Skip if too old
          const tweetAge = now - new Date(tweet.created_at).getTime();
          if (tweetAge > maxAge) {
            elizaLogger.log(`⏰ Skipping old retweet candidate (${Math.round(tweetAge / (60 * 60 * 1000))} hours old)`);
            continue;
          }
          
          // Skip if it's already a quote tweet or retweet
          if (tweet.isQuoteStatus || tweet.isRetweet) {
            elizaLogger.log(`🔄 Skipping quote/retweet`);
            continue;
          }
          
          // Try multiple possible property names for engagement metrics
          const likes = tweet.favorite_count || tweet.likes || tweet.public_metrics?.like_count || 0;
          const retweets = tweet.retweet_count || tweet.retweets || tweet.public_metrics?.retweet_count || 0;
          const replies = tweet.reply_count || tweet.replies || tweet.public_metrics?.reply_count || 0;
          
          // Calculate engagement score
          const engagementScore = calculateEngagementScore(likes, retweets, replies);
          
          elizaLogger.log(`📊 Retweet candidate engagement: ${likes} likes, ${retweets} RTs, ${replies} replies = ${engagementScore} score`);
          
          // For testing: Accept ALL tweets from target users regardless of engagement
          elizaLogger.log(`✅ Retweet candidate qualifies! Adding to candidates (target user)`);
          
          // Add engagement score and mark as target user tweet
          tweet.engagement_score = engagementScore;
          tweet.isTargetUser = true;
          tweet.targetUsername = username;
          candidateTweets.push(tweet);
        }

        // Rate limiting delay between users
        elizaLogger.log(`Rate limiting delay (${RATE_LIMIT_DELAY_MS}ms) before next user...`);
        await new Promise(resolve => setTimeout(resolve, RATE_LIMIT_DELAY_MS));
        
      } catch (error) {
        elizaLogger.error(`Error fetching tweets from @${username}:`, error);
        
        // If it's a rate limit error, wait longer
        if (error.message.includes('rate limit') || error.message.includes('429')) {
          elizaLogger.warn(`Rate limit detected, waiting ${RETRY_DELAY_BASE_MS}ms before continuing...`);
          await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_BASE_MS));
        }
        
        continue; // Skip this user and continue with others
      }
    }

    elizaLogger.log(`Found ${candidateTweets.length} target user retweet candidates`);
    return candidateTweets;
    
  } catch (error) {
    elizaLogger.error('Error fetching target user retweet candidates:', error);
    return [];
  }
}

/**
 * Get retweet candidates from timeline
 */
async function getTimelineRetweetCandidates(scraper: Scraper): Promise<any[]> {
  try {
    elizaLogger.log('Fetching retweet candidates from timeline...');
    
    // Use safe fetch with timeout and retry for timeline
    const timeline = await safeFetchTweets(scraper, '@me', 30);
    
    elizaLogger.log(`Retrieved ${timeline.length} tweets from timeline`);
    
    if (timeline.length === 0) {
      elizaLogger.log('No tweets found in timeline');
      return [];
    }

    const candidateTweets: any[] = [];
    const now = Date.now();
    const maxAge = MAX_RETWEET_AGE_HOURS * 60 * 60 * 1000;

    for (const tweet of timeline) {
      elizaLogger.log(`📋 Processing timeline retweet candidate from @${tweet.username}: "${tweet.text?.substring(0, 50)}..."`);
      
      // Skip if already processed
      if (isAlreadyProcessed(tweet.id)) {
        elizaLogger.log(`⏭️ Skipping already processed timeline retweet ${tweet.id}`);
        continue;
      }
      
      // Skip if too old
      const tweetAge = now - new Date(tweet.created_at).getTime();
      if (tweetAge > maxAge) {
        elizaLogger.log(`⏰ Skipping old timeline retweet candidate (${Math.round(tweetAge / (60 * 60 * 1000))} hours old)`);
        continue;
      }
      
      // Skip if it's our own tweet
      if (tweet.username === process.env.TWITTER_USERNAME) {
        elizaLogger.log(`👤 Skipping own tweet for retweet`);
        continue;
      }
      
      // Skip if it's already a quote tweet or retweet
      if (tweet.isQuoteStatus || tweet.isRetweet) {
        elizaLogger.log(`🔄 Skipping quote/retweet`);
        continue;
      }
      
      // Try multiple possible property names for engagement metrics
      const likes = tweet.favorite_count || tweet.likes || tweet.public_metrics?.like_count || 0;
      const retweets = tweet.retweet_count || tweet.retweets || tweet.public_metrics?.retweet_count || 0;
      const replies = tweet.reply_count || tweet.replies || tweet.public_metrics?.reply_count || 0;
      
      // Calculate engagement score
      const engagementScore = calculateEngagementScore(likes, retweets, replies);
      
      elizaLogger.log(`📊 Timeline retweet candidate engagement: ${likes} likes, ${retweets} RTs, ${replies} replies = ${engagementScore} score`);
      
      // For testing: Accept ALL timeline tweets regardless of engagement
      elizaLogger.log(`✅ Timeline retweet candidate qualifies! Adding to candidates`);
      
      // Add engagement score to tweet object
      tweet.engagement_score = engagementScore;
      tweet.isTargetUser = false;
      candidateTweets.push(tweet);
    }

    // Sort by engagement score (highest first)
    candidateTweets.sort((a, b) => b.engagement_score - a.engagement_score);
    
    elizaLogger.log(`Found ${candidateTweets.length} timeline retweet candidates`);
    return candidateTweets.slice(0, 3); // Return top 3 candidates from timeline
    
  } catch (error) {
    elizaLogger.error('Error fetching timeline retweet candidates:', error);
    return [];
  }
}

/**
 * Combined function to get all retweet candidates
 */
async function getAllRetweetCandidates(scraper: Scraper): Promise<any[]> {
  try {
    // Get tweets from both sources sequentially to avoid rate limiting
    elizaLogger.log('Fetching from target users first...');
    const targetUserTweets = await getTargetUserRetweetCandidates(scraper);
    
    // Add delay between different fetch operations
    elizaLogger.log(`Waiting ${RATE_LIMIT_DELAY_MS}ms before fetching timeline...`);
    await new Promise(resolve => setTimeout(resolve, RATE_LIMIT_DELAY_MS));
    
    elizaLogger.log('Fetching from timeline...');
    const timelineTweets = await getTimelineRetweetCandidates(scraper);

    // Combine and deduplicate
    const allTweets = [...targetUserTweets, ...timelineTweets];
    const uniqueTweets = allTweets.filter((tweet, index, self) => 
      index === self.findIndex(t => t.id === tweet.id)
    );

    // Sort by engagement score, with boost for target users
    uniqueTweets.sort((a, b) => {
      const scoreA = a.engagement_score + (a.isTargetUser ? 10 : 0); // Boost target users
      const scoreB = b.engagement_score + (b.isTargetUser ? 10 : 0);
      return scoreB - scoreA;
    });

    elizaLogger.log(`Combined ${uniqueTweets.length} total retweet candidates (${targetUserTweets.length} from targets, ${timelineTweets.length} from timeline)`);
    return uniqueTweets.slice(0, 5); // Return top 5 candidates
    
  } catch (error) {
    elizaLogger.error('Error getting retweet candidates:', error);
    return [];
  }
}

/**
 * Main retweet monitoring function
 */
async function monitorAndRetweet(runtime: IAgentRuntime): Promise<void> {
  // Try to acquire execution lock to prevent simultaneous execution with quote system
  const lockAcquired = await acquireExecutionLock('retweet');
  if (!lockAcquired) {
    elizaLogger.log('⏸️ Retweet system skipping cycle - quote system is running');
    return;
  }

  try {
    elizaLogger.log('🔄 Starting retweet monitoring cycle...');
    
    // Check if we should skip (too recent)
    const timeSinceLastRetweet = Date.now() - lastRetweetTime;
    if (timeSinceLastRetweet < RETWEET_INTERVAL) {
      elizaLogger.log(`⏰ Skipping retweet - too recent (${Math.round(timeSinceLastRetweet / 60000)}min ago)`);
      return;
    }

    const scraper = await getAuthenticatedScraper(runtime);
    if (!scraper) {
      elizaLogger.error('❌ Failed to get authenticated scraper for retweets');
      return;
    }

    // Get engaging tweets for retweeting
    const candidateTweets = await getAllRetweetCandidates(scraper);
    
    if (candidateTweets.length === 0) {
      elizaLogger.log('📭 No retweet-worthy tweets found');
      return;
    }

    // Select the best candidate (highest engagement)
    const selectedTweet = candidateTweets[0];
    const sourceType = selectedTweet.isTargetUser ? 'target user' : 'timeline';
    const userInfo = selectedTweet.isTargetUser ? ` (target: @${selectedTweet.targetUsername})` : '';
    
    elizaLogger.log(`🎯 Selected tweet for retweet from @${selectedTweet.username} (ID: ${selectedTweet.id}) (${selectedTweet.engagement_score} engagement, ${sourceType}${userInfo})`);
    
    // Double-check if this tweet was already processed (safety check)
    if (isAlreadyProcessed(selectedTweet.id)) {
      elizaLogger.warn(`🚨 DUPLICATE DETECTION: Tweet ${selectedTweet.id} was already processed! Aborting retweet.`);
      return;
    }

    // Build tweet URL
    const tweetUrl = `https://twitter.com/${selectedTweet.username}/status/${selectedTweet.id}`;

    // Check if dry run mode
    if (process.env.TWITTER_DRY_RUN === 'true') {
      elizaLogger.log('🏃‍♂️ DRY RUN - Would retweet:', {
        original: selectedTweet.text.substring(0, 100) + '...',
        author: selectedTweet.username,
        url: tweetUrl,
        engagement: selectedTweet.engagement_score,
        source: sourceType,
        isTargetUser: selectedTweet.isTargetUser
      });
    } else {
      // Post the retweet (just the URL)
      const success = await sendRetweet(scraper, tweetUrl);
      
      if (success) {
        elizaLogger.log(`✅ Retweet posted successfully!`);
        elizaLogger.log(`📝 Original: "${selectedTweet.text.substring(0, 100)}..."`);
        elizaLogger.log(`👤 Author: @${selectedTweet.username}`);
        elizaLogger.log(`🔗 URL: ${tweetUrl}`);
        elizaLogger.log(`📊 Source: ${sourceType} | Engagement: ${selectedTweet.engagement_score}`);
        
        // Mark as processed
        markAsProcessed(selectedTweet.id, 'retweet', tweetUrl);
        lastRetweetTime = Date.now();
        saveRetweetTiming(lastRetweetTime);
      } else {
        elizaLogger.error('❌ Failed to post retweet');
      }
    }

  } catch (error) {
    elizaLogger.error('Error in retweet monitoring:', error);
  } finally {
    // Always release the execution lock
    releaseExecutionLock('retweet');
  }
}

/**
 * Start retweet monitoring background process
 */
export function startRetweetMonitoring(runtime: IAgentRuntime): void {
  if (retweetInterval) {
    elizaLogger.log('Retweet monitoring already running');
    return;
  }

  // Load persistent timing on startup
  lastRetweetTime = loadRetweetTiming();

  elizaLogger.log('🚀 Starting retweet monitoring...');
  elizaLogger.log(`⏰ Will check for retweet opportunities every ${RETWEET_INTERVAL / (60 * 60 * 1000)} hours`);
  
  // Run immediately, then on interval
  monitorAndRetweet(runtime);
  
  retweetInterval = setInterval(() => {
    monitorAndRetweet(runtime);
  }, RETWEET_INTERVAL);
}

/**
 * Stop retweet monitoring
 */
export function stopRetweetMonitoring(): void {
  if (retweetInterval) {
    clearInterval(retweetInterval);
    retweetInterval = null;
    elizaLogger.log('⏹️ Retweet monitoring stopped');
  }
}

export const retweetAction: Action = {
  name: 'RETWEET',
  similes: ['RT', 'RETWEET', 'SHARE_TWEET'],
  description: 'Retweet high-engagement posts from followed accounts and target users',
  validate: async (runtime, _message, _state) => {
    const hasCredentials = !!process.env.TWITTER_USERNAME && !!process.env.TWITTER_PASSWORD;
    return hasCredentials;
  },
  handler: async (runtime, message, state) => {
    try {
      elizaLogger.log('🔄 Manual retweet request received');
      await monitorAndRetweet(runtime);
      return true;
    } catch (error) {
      elizaLogger.error('Error in manual retweet:', error);
      return false;
    }
  },
  examples: [
    [
      {
        user: '{{user1}}',
        content: { text: 'Retweet something interesting' },
      },
      {
        user: '{{agentName}}',
        content: { text: 'Looking for high-engagement tweets to retweet...' },
      },
    ],
    [
      {
        user: '{{user1}}',
        content: { text: 'Share some good content' },
      },
      {
        user: '{{agentName}}',
        content: { text: 'Finding the best content to share with my followers...' },
      },
    ],
  ],
}; 