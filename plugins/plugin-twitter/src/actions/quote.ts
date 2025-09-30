import { type Action, elizaLogger, type IAgentRuntime, type Memory, type State, composeContext, generateObjectDeprecated, ModelClass } from '@elizaos/core';
import { getAuthenticatedScraper } from './post.ts';
import { Scraper } from 'agent-twitter-client';
import { isAlreadyProcessed, markAsProcessed } from '../utils/tweetCache.ts';
import { acquireExecutionLock, releaseExecutionLock } from '../utils/executionLock.ts';
import { quoteTemplate } from '../templates.ts';
import { isQuoteContent, TweetSchema } from '../types.ts';
import { writeFileSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';

// Quote tweet interval - every 12 hours (2x per day)
const QUOTE_TWEET_INTERVAL = 12 * 60 * 60 * 1000; // 12 hours
let quoteInterval: NodeJS.Timeout | null = null;
let lastQuoteTime = 0;

// Persistent timing file
const QUOTE_TIMING_FILE = join(process.cwd(), 'quote-timing.json');

// Using shared cache from tweetCache.ts to coordinate with retweet system

// Minimum engagement score for quote-worthy tweets (lowered to 0 for testing)
const MIN_ENGAGEMENT_SCORE = 0;

// Maximum age for tweets to quote (extended to 72 hours for testing)
const MAX_TWEET_AGE_HOURS = 72;

// Rate limiting and timeout configuration
const REQUEST_TIMEOUT_MS = 30000; // 30 seconds timeout
const RATE_LIMIT_DELAY_MS = 2000; // 2 seconds between requests
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_DELAY_BASE_MS = 5000; // 5 seconds base delay for retries

// Target users to monitor for quote-worthy tweets
// You can configure this list with high-value accounts
const TARGET_USERS = [
  'autosport', // Max Verstappen
  'F1BigData', // Lewis Hamilton  
  'ESPNF1', // Red Bull Racing
  'agent_daredevil', // Coinbase
  // Add more target accounts here
];

/**
 * Persistent timing data structure
 */
interface QuoteTiming {
  lastQuoteTime: number;
  timestamp: number;
}

/**
 * Save quote timing to persistent storage
 */
function saveQuoteTiming(time: number): void {
  try {
    const timingData: QuoteTiming = {
      lastQuoteTime: time,
      timestamp: Date.now()
    };
    writeFileSync(QUOTE_TIMING_FILE, JSON.stringify(timingData, null, 2));
    elizaLogger.log(`💾 Quote timing saved: ${new Date(time).toISOString()}`);
  } catch (error) {
    elizaLogger.error('❌ Failed to save quote timing:', error);
  }
}

/**
 * Load quote timing from persistent storage
 */
function loadQuoteTiming(): number {
  try {
    if (!existsSync(QUOTE_TIMING_FILE)) {
      elizaLogger.log('📂 No existing quote timing file found, starting fresh');
      return 0;
    }

    const timingData: QuoteTiming = JSON.parse(readFileSync(QUOTE_TIMING_FILE, 'utf-8'));
    const timeSinceLastQuote = Date.now() - timingData.lastQuoteTime;
    
    elizaLogger.log(`📂 Loaded quote timing: ${new Date(timingData.lastQuoteTime).toISOString()}`);
    elizaLogger.log(`⏰ Time since last quote: ${Math.round(timeSinceLastQuote / (60 * 60 * 1000))} hours`);
    
    return timingData.lastQuoteTime;
  } catch (error) {
    elizaLogger.error('❌ Failed to load quote timing:', error);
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
    elizaLogger.log(`🌐 Calling scraper.getTweets("${username}", ${count})`);
    const tweetsGenerator = scraper.getTweets(username, count);
    const tweets: any[] = [];
    
    try {
      for await (const tweet of tweetsGenerator) {
        elizaLogger.log(`📬 Fetched tweet ${tweets.length + 1}: "${tweet.text?.substring(0, 30)}..."`);
        tweets.push(tweet);
        if (tweets.length >= count) break;
      }
      elizaLogger.log(`✅ Successfully fetched ${tweets.length} tweets for ${username}`);
    } catch (error) {
      elizaLogger.error(`❌ Error fetching tweets for ${username}:`, error);
      throw error;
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
 * Detect relevant topics in tweet text
 */
function detectTopics(text: string): string[] {
  const topics: string[] = [];
  const lowerText = text.toLowerCase();
  
  // F1 related keywords
  const f1Keywords = ['f1', 'formula', 'hamilton', 'verstappen', 'ferrari', 'mercedes', 'red bull', 'mclaren', 'racing', 'monaco', 'silverstone', 'spa', 'monza', 'suzuka'];
  const cryptoKeywords = ['crypto', 'bitcoin', 'btc', 'ethereum', 'eth', 'web3', 'defi', 'nft', 'blockchain', 'solana', 'gaming'];
  const techKeywords = ['ai', 'tech', 'startup', 'innovation', 'performance', 'speed', 'optimization'];

  if (f1Keywords.some(keyword => lowerText.includes(keyword))) {
    topics.push('Formula 1');
  }
  if (cryptoKeywords.some(keyword => lowerText.includes(keyword))) {
    topics.push('Crypto/Web3');
  }
  if (techKeywords.some(keyword => lowerText.includes(keyword))) {
    topics.push('Technology');
  }
  
  return topics.length > 0 ? topics : ['General'];
}

/**
 * Simple tweet sending function
 */
async function sendQuoteTweet(scraper: Scraper, content: string): Promise<boolean> {
  try {
    const result = await scraper.sendTweet(content);
    const body = await result.json();
    
    if (body.errors) {
      elizaLogger.error('Twitter API error:', body.errors[0]);
      return false;
    }
    
    return !!body?.data?.create_tweet?.tweet_results?.result;
  } catch (error) {
    elizaLogger.error('Error sending quote tweet:', error);
    return false;
  }
}

/**
 * Generate LLM-powered quote tweet content that's contextually relevant to the original tweet
 */
async function generateQuoteContent(runtime: IAgentRuntime, originalTweet: any, topics: string[], _message?: Memory, state?: State): Promise<string> {
  // Quick fallback check - if we detect any issues, use fallback immediately
  if (!originalTweet || !originalTweet.text) {
    elizaLogger.warn('⚠️ Invalid tweet data, using fallback quote');
    return getFallbackQuote(topics);
  }

  // Temporary bypass for debugging - set environment variable to skip LLM
  if (process.env.SKIP_LLM_QUOTES === 'true') {
    elizaLogger.log('⚠️ Skipping LLM generation (SKIP_LLM_QUOTES=true), using fallback');
    return getFallbackQuote(topics);
  }

  try {
    elizaLogger.log(`🤖 Generating LLM-powered quote for tweet: "${originalTweet.text?.substring(0, 50)}..."`);
    
    // Create a simple, focused template for quote generation
    const simpleQuoteTemplate = `You are {{agentName}}, an F1 racing expert and crypto enthusiast with a sarcastic, witty personality.

TWEET TO QUOTE: "{{originalTweet}}" by @{{originalAuthor}} ({{likes}} likes, {{retweets}} retweets)
TOPICS: {{detectedTopics}}

TASK: Write a quote tweet response (under 180 characters) that adds your F1/crypto commentary.

EXAMPLES:
- "This reminds me of Hamilton in Silverstone - pure class"
- "Slower than a Williams in Monaco but ok..."
- "Web3 vibes but make it faster than a Red Bull"

CRITICAL: Respond with ONLY this exact JSON structure:
{"text": "your quote tweet here"}

Do NOT include any other text, explanations, or formatting.`;

    // Prepare minimal, clean context to avoid LLM confusion
    const cleanState = {
      originalAuthor: originalTweet.username || 'Unknown',
      originalTweet: originalTweet.text || '',
      likes: originalTweet.favorite_count || originalTweet.likes || 0,
      retweets: originalTweet.retweet_count || originalTweet.retweets || 0,
      detectedTopics: topics.join(', ') || 'General',
      agentName: runtime.character?.name || 'Agent Hellracer'
    };

    elizaLogger.log(`📝 Clean context prepared:`, {
      originalAuthor: cleanState.originalAuthor,
      originalTweetLength: cleanState.originalTweet.length,
      engagement: `${cleanState.likes}L ${cleanState.retweets}RT`,
      topics: cleanState.detectedTopics,
      agentName: cleanState.agentName
    });

    // Use direct template replacement to avoid State type issues
    let context = simpleQuoteTemplate
      .replace(/\{\{originalAuthor\}\}/g, cleanState.originalAuthor)
      .replace(/\{\{originalTweet\}\}/g, cleanState.originalTweet)
      .replace(/\{\{likes\}\}/g, cleanState.likes.toString())
      .replace(/\{\{retweets\}\}/g, cleanState.retweets.toString())
      .replace(/\{\{detectedTopics\}\}/g, cleanState.detectedTopics)
      .replace(/\{\{agentName\}\}/g, cleanState.agentName);

    elizaLogger.log(`📋 Final context length: ${context.length} chars`);
    elizaLogger.log(`📋 Context preview: ${context.substring(0, 200)}...`);

    elizaLogger.log(`📝 Context prepared, starting LLM generation...`);
    
    // Add timeout protection to LLM generation (10 seconds max with clean context)
    const generateWithTimeout = async () => {
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => {
          reject(new Error('LLM generation timed out after 10 seconds'));
        }, 10000);
      });

      const generationPromise = generateObjectDeprecated({
        runtime,
        context,
        modelClass: ModelClass.SMALL
      });

      return Promise.race([generationPromise, timeoutPromise]);
    };

    elizaLogger.log(`🔄 Calling LLM generation...`);
    const quoteContentObject = await generateWithTimeout();
    elizaLogger.log(`✅ LLM generation completed`);

    // Log the raw response for debugging
    elizaLogger.log(`🎯 Raw LLM response type:`, typeof quoteContentObject);
    elizaLogger.log(`🎯 Raw LLM response:`, JSON.stringify(quoteContentObject, null, 2));
    elizaLogger.log(`🎯 Response keys:`, Object.keys(quoteContentObject || {}));

    // Check different possible response structures
    let tweetObject = null;
    
    if (quoteContentObject?.object) {
      // Standard structure with .object property
      tweetObject = quoteContentObject.object;
      elizaLogger.log(`📋 Using .object property`);
    } else if (quoteContentObject && typeof quoteContentObject === 'object' && quoteContentObject.text) {
      // Direct object structure
      tweetObject = quoteContentObject;
      elizaLogger.log(`📋 Using direct object structure`);
    } else if (typeof quoteContentObject === 'string') {
      // String response - try to parse as JSON
      try {
        tweetObject = JSON.parse(quoteContentObject);
        elizaLogger.log(`📋 Parsed string response as JSON`);
      } catch (e) {
        elizaLogger.warn(`❌ Failed to parse string response as JSON:`, e.message);
      }
    }

    elizaLogger.log(`🎯 Final tweetObject:`, tweetObject);

    // Validate the extracted content
    if (!tweetObject) {
      elizaLogger.warn('❌ No valid tweet object found in response, falling back to default');
      return getFallbackQuote(topics);
    }

    // Test Zod validation specifically
    const zodValidation = TweetSchema.safeParse(tweetObject);
    elizaLogger.log(`🔍 Zod validation result:`, {
      success: zodValidation.success,
      error: zodValidation.success ? null : zodValidation.error.issues,
      data: zodValidation.success ? zodValidation.data : null
    });

    // More lenient validation - just check if text property exists and is string
    if (!tweetObject.text || typeof tweetObject.text !== 'string') {
      elizaLogger.warn('❌ No valid text property found in response');
      elizaLogger.log('❌ tweetObject structure:', JSON.stringify(tweetObject, null, 2));
      return getFallbackQuote(topics);
    }

    elizaLogger.log('✅ Found valid text property, proceeding with generation');

    let quoteText = (tweetObject.text || '').trim();
    
    if (!quoteText) {
      elizaLogger.warn('❌ Empty quote text generated, falling back to default');
      return getFallbackQuote(topics);
    }

    // Ensure it's under 180 characters for quote tweets (strict requirement)
    if (quoteText.length > 180) {
      elizaLogger.warn(`⚠️ Generated quote too long (${quoteText.length} chars), truncating...`);
      quoteText = truncateToCompleteSentence(quoteText, 180);
    }

    elizaLogger.log(`✅ Final quote generated: "${quoteText}" (${quoteText.length} chars)`);
    return quoteText;

  } catch (error) {
    elizaLogger.error('❌ Error generating LLM quote content:', {
      message: error.message,
      stack: error.stack,
      name: error.name
    });
    
    // Always fall back to static quote on any error
    elizaLogger.log('🔄 Using fallback quote due to LLM error');
    return getFallbackQuote(topics);
  }
}

/**
 * Fallback quote generation for when LLM fails
 */
function getFallbackQuote(topics: string[]): string {
  const f1Fallbacks = [
    "This hits different when you know F1 🏎️",
    "Faster than a DRS overtake but okay...",
    "Getting serious Red Bull energy here"
  ];

  const cryptoFallbacks = [
    "Web3 gaming vibes 🚀",
    "This is why we're early to crypto",
    "Smart contract level precision here"
  ];

  const generalFallbacks = [
    "Facts. No printer detected 🔥",
    "This is the way 🏁",
    "Performance optimization at its finest"
  ];

  if (topics.includes('Formula 1')) {
    return f1Fallbacks[Math.floor(Math.random() * f1Fallbacks.length)];
  } else if (topics.includes('Crypto/Web3')) {
    return cryptoFallbacks[Math.floor(Math.random() * cryptoFallbacks.length)];
  }
  
  return generalFallbacks[Math.floor(Math.random() * generalFallbacks.length)];
}

/**
 * Helper function to truncate text to complete sentence within character limit
 */
function truncateToCompleteSentence(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;

  const truncated = text.substring(0, maxLength);
  const lastPeriod = truncated.lastIndexOf('.');
  const lastQuestion = truncated.lastIndexOf('?');
  const lastExclamation = truncated.lastIndexOf('!');

  const lastSentenceEnd = Math.max(lastPeriod, lastQuestion, lastExclamation);

  return lastSentenceEnd > 0 ? truncated.substring(0, lastSentenceEnd + 1) : truncated;
}

/**
 * Fetch recent tweets from TARGET_USERS specifically
 */
async function getTargetUserTweets(scraper: Scraper): Promise<any[]> {
  try {
    elizaLogger.log(`Fetching tweets from ${TARGET_USERS.length} target users...`);
    
    const candidateTweets: any[] = [];
    const now = Date.now();
    const maxAge = MAX_TWEET_AGE_HOURS * 60 * 60 * 1000;

    // Get tweets from each target user
    for (const username of TARGET_USERS) {
      try {
        elizaLogger.log(`Fetching tweets from @${username}...`);
        
        // Use safe fetch with timeout and retry
        elizaLogger.log(`🔍 Starting tweet fetch for @${username}...`);
        const userTweets = await safeFetchTweets(scraper, username, 10);
        
                elizaLogger.log(`📥 Retrieved ${userTweets.length} raw tweets from @${username}`);
        
        // Show sample of what we got
        if (userTweets.length > 0) {
          elizaLogger.log(`📝 Sample tweets from @${username}:`);
          userTweets.slice(0, 3).forEach((tweet, i) => {
            const age = Math.round((Date.now() - new Date(tweet.created_at).getTime()) / (60 * 60 * 1000));
            elizaLogger.log(`  ${i+1}. "${tweet.text?.substring(0, 60)}..." (${age}h old, ${tweet.favorite_count || 0}❤️ ${tweet.retweet_count || 0}🔄 ${tweet.reply_count || 0}💬)`);
          });
        }

        for (const tweet of userTweets) {
          elizaLogger.log(`📋 Processing tweet from @${username}: "${tweet.text?.substring(0, 50)}..."`);
          
          // Debug: Show tweet ID information
          elizaLogger.log(`🆔 TWEET ID DEBUG: tweet.id = "${tweet.id}" (type: ${typeof tweet.id})`);
          elizaLogger.log(`🆔 TWEET PROPERTIES: id=${tweet.id}, id_str=${tweet.id_str}, rest_id=${tweet.rest_id}`);
          
          // Debug: Show all available properties on the tweet object
          elizaLogger.log(`🔍 Tweet object properties:`, Object.keys(tweet));
          elizaLogger.log(`🔍 Raw engagement data:`, {
            favorite_count: tweet.favorite_count,
            retweet_count: tweet.retweet_count, 
            reply_count: tweet.reply_count,
            likes: tweet.likes,
            retweets: tweet.retweets,
            replies: tweet.replies,
            public_metrics: tweet.public_metrics,
            engagement_metrics: tweet.engagement_metrics
          });
          
          // Skip if already processed
          if (isAlreadyProcessed(tweet.id)) {
            elizaLogger.log(`⏭️ Skipping already processed tweet ${tweet.id}`);
            continue;
          }
          
          // Skip if too old
          const tweetAge = now - new Date(tweet.created_at).getTime();
          if (tweetAge > maxAge) {
            elizaLogger.log(`⏰ Skipping old tweet (${Math.round(tweetAge / (60 * 60 * 1000))} hours old)`);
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
          
          elizaLogger.log(`📊 Tweet engagement: ${likes} likes, ${retweets} RTs, ${replies} replies = ${engagementScore} score`);
          
          // For testing: Accept ALL tweets from target users regardless of engagement
          elizaLogger.log(`✅ Tweet qualifies! Adding to candidates (target user)`);
          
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

    elizaLogger.log(`Found ${candidateTweets.length} target user tweet candidates`);
    return candidateTweets;
    
  } catch (error) {
    elizaLogger.error('Error fetching target user tweets:', error);
    return [];
  }
}

/**
 * Fetch recent tweets from followed accounts and score them (existing function)
 */
async function getEngagingTweets(scraper: Scraper): Promise<any[]> {
  try {
    elizaLogger.log('Fetching tweets from timeline for quote candidates...');
    
    // Use safe fetch with timeout and retry for timeline
    elizaLogger.log(`🔍 Starting timeline fetch...`);
    const timeline = await safeFetchTweets(scraper, '@me', 50);
    
    elizaLogger.log(`📥 Retrieved ${timeline.length} raw tweets from timeline`);
    
    if (timeline.length === 0) {
      elizaLogger.log('No tweets found in timeline');
      return [];
    }

    const candidateTweets: any[] = [];
    const now = Date.now();
    const maxAge = MAX_TWEET_AGE_HOURS * 60 * 60 * 1000;

    for (const tweet of timeline) {
      elizaLogger.log(`📋 Processing timeline tweet from @${tweet.username}: "${tweet.text?.substring(0, 50)}..."`);
      
      // Skip if already processed
      if (isAlreadyProcessed(tweet.id)) {
        elizaLogger.log(`⏭️ Skipping already processed tweet ${tweet.id}`);
        continue;
      }
      
      // Skip if too old
      const tweetAge = now - new Date(tweet.created_at).getTime();
      if (tweetAge > maxAge) {
        elizaLogger.log(`⏰ Skipping old tweet (${Math.round(tweetAge / (60 * 60 * 1000))} hours old)`);
        continue;
      }
      
      // Skip if it's our own tweet
      if (tweet.username === process.env.TWITTER_USERNAME) {
        elizaLogger.log(`👤 Skipping own tweet`);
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
      
      elizaLogger.log(`📊 Timeline tweet engagement: ${likes} likes, ${retweets} RTs, ${replies} replies = ${engagementScore} score`);
      
      // For testing: Accept ALL timeline tweets regardless of engagement
      elizaLogger.log(`✅ Timeline tweet qualifies! Adding to candidates`);
      
      // Add engagement score to tweet object
      tweet.engagement_score = engagementScore;
      tweet.isTargetUser = false;
      candidateTweets.push(tweet);
    }

    // Sort by engagement score (highest first)
    candidateTweets.sort((a, b) => b.engagement_score - a.engagement_score);
    
    elizaLogger.log(`Found ${candidateTweets.length} timeline quote-worthy tweets`);
    return candidateTweets.slice(0, 5); // Return top 5 candidates
    
  } catch (error) {
    elizaLogger.error('Error fetching engaging tweets:', error);
    return [];
  }
}

/**
 * Combined function to get both target user tweets and timeline tweets
 */
async function getAllQuoteCandidates(scraper: Scraper): Promise<any[]> {
  try {
    // Get tweets from both sources sequentially to avoid rate limiting
    elizaLogger.log('Fetching from target users first...');
    const targetUserTweets = await getTargetUserTweets(scraper);
    
    // Add delay between different fetch operations
    elizaLogger.log(`Waiting ${RATE_LIMIT_DELAY_MS}ms before fetching timeline...`);
    await new Promise(resolve => setTimeout(resolve, RATE_LIMIT_DELAY_MS));
    
    elizaLogger.log('Fetching from timeline...');
    const timelineTweets = await getEngagingTweets(scraper);

    // Combine and deduplicate
    const allTweets = [...targetUserTweets, ...timelineTweets];
    const uniqueTweets = allTweets.filter((tweet, index, self) => 
      index === self.findIndex(t => t.id === tweet.id)
    );

    // Sort by engagement score, but give slight boost to target users
    uniqueTweets.sort((a, b) => {
      const scoreA = a.engagement_score + (a.isTargetUser ? 5 : 0); // Boost target users
      const scoreB = b.engagement_score + (b.isTargetUser ? 5 : 0);
      return scoreB - scoreA;
    });

    elizaLogger.log(`Combined ${uniqueTweets.length} total quote candidates (${targetUserTweets.length} from targets, ${timelineTweets.length} from timeline)`);
    return uniqueTweets.slice(0, 10); // Return top 10 candidates
    
  } catch (error) {
    elizaLogger.error('Error getting quote candidates:', error);
    return [];
  }
}

/**
 * Core quote tweet logic (shared between manual and automatic modes)
 */
async function executeQuoteTweet(runtime: IAgentRuntime, isManualRequest: boolean = false): Promise<boolean> {
  try {
    elizaLogger.log(`🔄 Starting quote tweet ${isManualRequest ? 'manual request' : 'monitoring cycle'}...`);
    
    // For automatic monitoring, check if we should skip (too recent)
    if (!isManualRequest) {
      const timeSinceLastQuote = Date.now() - lastQuoteTime;
      if (timeSinceLastQuote < QUOTE_TWEET_INTERVAL) {
        elizaLogger.log(`⏰ Skipping quote - too recent (${Math.round(timeSinceLastQuote / 60000)}min ago)`);
        return false;
      }
    }

    const scraper = await getAuthenticatedScraper(runtime);
    if (!scraper) {
      elizaLogger.error('❌ Failed to get authenticated scraper for quote tweets');
      return false;
    }

    // Get engaging tweets from BOTH target users and timeline
    const candidateTweets = await getAllQuoteCandidates(scraper);
    
    if (candidateTweets.length === 0) {
      elizaLogger.log('📭 No quote-worthy tweets found');
      return false;
    }

    // Select the best candidate (highest engagement + target user boost)
    const selectedTweet = candidateTweets[0];
    const sourceType = selectedTweet.isTargetUser ? 'target user' : 'timeline';
    const userInfo = selectedTweet.isTargetUser ? ` (target: @${selectedTweet.targetUsername})` : '';
    
    elizaLogger.log(`🎯 Selected tweet from @${selectedTweet.username} (ID: ${selectedTweet.id}) (${selectedTweet.engagement_score} engagement, ${sourceType}${userInfo})`);
    
    // Double-check if this tweet was already processed (safety check)
    if (isAlreadyProcessed(selectedTweet.id)) {
      elizaLogger.warn(`🚨 DUPLICATE DETECTION: Tweet ${selectedTweet.id} was already processed! Aborting quote.`);
      return false;
    }

    // Detect topics and generate quote
    const topics = detectTopics(selectedTweet.text);
    const quoteText = await generateQuoteContent(runtime, selectedTweet, topics);

    // Check if dry run mode
    if (process.env.TWITTER_DRY_RUN === 'true') {
      elizaLogger.log(`🏃‍♂️ DRY RUN - Would quote tweet (${isManualRequest ? 'manual' : 'auto'}):`, {
        original: selectedTweet.text.substring(0, 50) + '...',
        author: selectedTweet.username,
        quote: quoteText,
        engagement: selectedTweet.engagement_score,
        topics,
        source: sourceType,
        isTargetUser: selectedTweet.isTargetUser
      });
      return true;
    } else {
      // Post the quote tweet with original tweet URL
      const quoteTweetUrl = `https://twitter.com/${selectedTweet.username}/status/${selectedTweet.id}`;
      const fullContent = `${quoteText} ${quoteTweetUrl}`;
      
      const success = await sendQuoteTweet(scraper, fullContent);
      
      if (success) {
        elizaLogger.log(`✅ Quote tweet posted successfully! (${isManualRequest ? 'Manual request' : 'Auto monitoring'})`);
        elizaLogger.log(`📝 Quote: "${quoteText}"`);
        elizaLogger.log(`🔗 Original: ${quoteTweetUrl}`);
        elizaLogger.log(`📊 Source: ${sourceType} | Engagement: ${selectedTweet.engagement_score}`);
        
        // Mark as processed
        markAsProcessed(selectedTweet.id, 'quote', quoteTweetUrl);
        lastQuoteTime = Date.now();
        saveQuoteTiming(lastQuoteTime);
        return true;
      } else {
        elizaLogger.error('❌ Failed to post quote tweet');
        return false;
      }
    }

  } catch (error) {
    elizaLogger.error(`Error in quote tweet ${isManualRequest ? 'manual request' : 'monitoring'}:`, error);
    return false;
  }
}

/**
 * Manual quote tweet function (bypasses execution lock for immediate user requests)
 */
async function handleManualQuoteRequest(runtime: IAgentRuntime): Promise<boolean> {
  elizaLogger.log('👤 Processing manual quote tweet request (bypassing automatic locks)...');
  return await executeQuoteTweet(runtime, true);
}

/**
 * Main quote tweet monitoring function (for automatic background monitoring)
 */
async function monitorAndQuoteTweets(runtime: IAgentRuntime): Promise<void> {
  // Try to acquire execution lock to prevent simultaneous execution with retweet system
  const lockAcquired = await acquireExecutionLock('quote');
  if (!lockAcquired) {
    elizaLogger.log('⏸️ Quote system skipping cycle - retweet system is running');
    return;
  }

  try {
    // Use the shared core logic for automatic monitoring
    await executeQuoteTweet(runtime, false);
  } catch (error) {
    elizaLogger.error('Error in quote tweet monitoring:', error);
  } finally {
    // Always release the execution lock
    releaseExecutionLock('quote');
  }
}

/**
 * Start quote tweet monitoring background process
 */
export function startQuoteTweetMonitoring(runtime: IAgentRuntime): void {
  if (quoteInterval) {
    elizaLogger.log('Quote tweet monitoring already running');
    return;
  }

  // Load persistent timing on startup
  lastQuoteTime = loadQuoteTiming();

  elizaLogger.log('🚀 Starting quote tweet monitoring...');
  elizaLogger.log(`⏰ Will check for quote opportunities every ${QUOTE_TWEET_INTERVAL / (60 * 60 * 1000)} hours`);
  
  // Run immediately, then on interval
  monitorAndQuoteTweets(runtime);
  
  quoteInterval = setInterval(() => {
    monitorAndQuoteTweets(runtime);
  }, QUOTE_TWEET_INTERVAL);
}

/**
 * Stop quote tweet monitoring
 */
export function stopQuoteTweetMonitoring(): void {
  if (quoteInterval) {
    clearInterval(quoteInterval);
    quoteInterval = null;
    elizaLogger.log('⏹️ Quote tweet monitoring stopped');
  }
}

export const quoteAction: Action = {
  name: 'QUOTE_TWEET',
  similes: ['QUOTE', 'QT', 'QUOTE_TWEET'],
  description: 'Quote tweet an engaging post from followed accounts with commentary',
  validate: async (runtime, _message, _state) => {
    const hasCredentials = !!process.env.TWITTER_USERNAME && !!process.env.TWITTER_PASSWORD;
    return hasCredentials;
  },
  handler: async (runtime, message, state) => {
    try {
      elizaLogger.log('🎯 Manual quote tweet request received');
      const success = await handleManualQuoteRequest(runtime);
      return success;
    } catch (error) {
      elizaLogger.error('Error in manual quote tweet:', error);
      return false;
    }
  },
  examples: [
    [
      {
        user: '{{user1}}',
        content: { text: 'Quote some interesting tweets' },
      },
      {
        user: '{{agentName}}',
        content: { text: 'Looking for engaging tweets to quote with my F1 expert commentary...' },
      },
    ],
  ],
}; 