import { type Action, composeContext, elizaLogger, generateObjectDeprecated, type IAgentRuntime, type Memory, ModelClass, type State } from '@elizaos/core';
import { Scraper } from 'agent-twitter-client';
import { tweetTemplate } from '../templates.ts';
import { isTweetContent, TweetSchema } from '../types.ts';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';

export const DEFAULT_MAX_TWEET_LENGTH = 100;

// Session persistence
const TWITTER_COOKIES_FILE = join(process.cwd(), 'twitter-session.json');
const LOGIN_EXPIRY_TIME = 24 * 60 * 60 * 1000; // 24 hours in milliseconds

// Global session management variables
let globalScraper: Scraper | null = null;
let lastLoginTime: number = 0;

function saveTwitterSession(cookies: any): void {
  try {
    const sessionData = {
      cookies,
      timestamp: Date.now(),
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      // Add some basic device fingerprinting to help maintain consistency
      deviceFingerprint: {
        platform: 'Win32',
        language: 'en-US',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
      }
    };
    writeFileSync(TWITTER_COOKIES_FILE, JSON.stringify(sessionData, null, 2));
    elizaLogger.log('Twitter session saved to disk with device fingerprint');
  } catch (error) {
    elizaLogger.error('Failed to save Twitter session:', error.message);
  }
}

function loadTwitterSession(): any {
  try {
    if (!existsSync(TWITTER_COOKIES_FILE)) {
      elizaLogger.log('No existing Twitter session file found');
      return null;
    }

    const sessionData = JSON.parse(readFileSync(TWITTER_COOKIES_FILE, 'utf-8'));
    const currentTime = Date.now();
    
    // Check if session is expired (older than 7 days)
    const SESSION_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days
    if (currentTime - sessionData.timestamp > SESSION_MAX_AGE) {
      elizaLogger.log('Twitter session expired, will create new session');
      return null;
    }

    elizaLogger.log('Loading existing Twitter session from disk');
    return sessionData.cookies;
  } catch (error) {
    elizaLogger.error('Failed to load Twitter session:', error.message);
    return null;
  }
}

function clearTwitterSession(): void {
  elizaLogger.log('Clearing Twitter session cache');
  globalScraper = null;
  lastLoginTime = 0;
  
  // Also remove the session file
  try {
    if (existsSync(TWITTER_COOKIES_FILE)) {
      const fs = require('fs');
      fs.unlinkSync(TWITTER_COOKIES_FILE);
      elizaLogger.log('Twitter session file deleted');
    }
  } catch (error) {
    elizaLogger.warn('Failed to delete session file:', error.message);
  }
}

function truncateToCompleteSentence(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;

  const truncated = text.substring(0, maxLength);
  const lastPeriod = truncated.lastIndexOf('.');
  const lastQuestion = truncated.lastIndexOf('?');
  const lastExclamation = truncated.lastIndexOf('!');

  const lastSentenceEnd = Math.max(lastPeriod, lastQuestion, lastExclamation);

  return lastSentenceEnd > 0 ? truncated.substring(0, lastSentenceEnd + 1) : truncated;
}

async function composeTweet(runtime: IAgentRuntime, _message: Memory, state?: State): Promise<string> {
  try {
    const context = composeContext({ state, template: tweetTemplate });

    const tweetContentObject = await generateObjectDeprecated({
      runtime,
      context,
      modelClass: ModelClass.SMALL
    });

    if (!isTweetContent(tweetContentObject.object)) {
      elizaLogger.error('Invalid tweet content:', tweetContentObject.object);
      return;
    }

    let trimmedContent = tweetContentObject.object.text.trim();

    // Truncate the content to the maximum tweet length specified in the environment settings.
    const maxTweetLength = runtime.getSetting('MAX_TWEET_LENGTH');
    if (maxTweetLength) {
      trimmedContent = truncateToCompleteSentence(trimmedContent, Number(maxTweetLength));
    }

    return trimmedContent;
  } catch (error) {
    elizaLogger.error('Error composing tweet:', error);
    throw error;
  }
}

async function sendTweet(twitterClient: Scraper, content: string) {
  const result = await twitterClient.sendTweet(content);

  const body = await result.json();
  elizaLogger.log('Tweet response:', body);

  // Check for Twitter API errors
  if (body.errors) {
    const error = body.errors[0];
    elizaLogger.error(`Twitter API error (${error.code}): ${error.message}`);
    return false;
  }

  // Check for successful tweet creation
  if (!body?.data?.create_tweet?.tweet_results?.result) {
    elizaLogger.error('Failed to post tweet: No tweet result in response');
    return false;
  }

  return true;
}

async function getAuthenticatedScraper(runtime: IAgentRuntime): Promise<Scraper> {
  const currentTime = Date.now();
  
  // Check if we have a valid existing session
  if (globalScraper && (currentTime - lastLoginTime) < LOGIN_EXPIRY_TIME) {
    try {
      // Verify the session is still valid
      if (await globalScraper.isLoggedIn()) {
        elizaLogger.log('Using existing Twitter session from memory');
        return globalScraper;
      }
    } catch (error) {
      elizaLogger.warn('Existing session validation failed:', error.message);
    }
  }

  // Try to load session from disk first
  const savedCookies = loadTwitterSession();
  
  if (savedCookies) {
    try {
      elizaLogger.log('Attempting to restore Twitter session from saved cookies');
      const scraper = new Scraper();
      
      // Load cookies into the scraper - try multiple approaches
      let cookiesSet = false;
      
      if (typeof (scraper as any).setCookies === 'function') {
        elizaLogger.log('Using setCookies method');
        await (scraper as any).setCookies(savedCookies);
        cookiesSet = true;
      } else if ((scraper as any).jar && savedCookies) {
        elizaLogger.log('Using tough-cookie jar approach');
        // If using tough-cookie jar, set cookies manually
        const jar = (scraper as any).jar;
        if (typeof savedCookies === 'string') {
          jar.setCookieSync(savedCookies, 'https://twitter.com');
        } else if (Array.isArray(savedCookies)) {
          for (const cookie of savedCookies) {
            jar.setCookieSync(cookie, 'https://twitter.com');
          }
        }
        cookiesSet = true;
      } else if ((scraper as any).session) {
        elizaLogger.log('Setting session object directly');
        (scraper as any).session = savedCookies;
        cookiesSet = true;
      } else {
        elizaLogger.warn('No method available to set cookies on scraper');
      }
      
      if (!cookiesSet) {
        elizaLogger.warn('Failed to set cookies, skipping session restore');
        return null;
      }
      
      // Verify the restored session works
      if (await scraper.isLoggedIn()) {
        elizaLogger.log('Successfully restored Twitter session from cookies');
        globalScraper = scraper;
        lastLoginTime = currentTime;
        return scraper;
      } else {
        elizaLogger.warn('Saved cookies are invalid, will create new session');
      }
    } catch (error) {
      elizaLogger.warn('Failed to restore session from cookies:', error.message);
    }
  }

  // Need to create a new session with fresh login
  elizaLogger.log('Creating new Twitter session with credentials...');
  
  const scraper = new Scraper();
  const username = runtime.getSetting('TWITTER_USERNAME');
  const password = runtime.getSetting('TWITTER_PASSWORD');
  const email = runtime.getSetting('TWITTER_EMAIL');
  const twitter2faSecret = runtime.getSetting('TWITTER_2FA_SECRET');

  if (!username || !password) {
    throw new Error('Twitter credentials not configured in environment');
  }

  // Login with credentials
  await scraper.login(username, password, email, twitter2faSecret);
  
  // Wait a moment for the login to fully settle
  await new Promise(resolve => setTimeout(resolve, 2000));
  
  if (!(await scraper.isLoggedIn())) {
    throw new Error('Failed to login to Twitter');
  }

  elizaLogger.log('Twitter login successful - session established');

  // Debug: Log available methods on scraper for troubleshooting
  elizaLogger.log('Available scraper methods:', Object.getOwnPropertyNames(scraper).filter(name => typeof (scraper as any)[name] === 'function'));
  elizaLogger.log('Available scraper properties:', Object.getOwnPropertyNames(scraper).filter(name => typeof (scraper as any)[name] !== 'function'));

  // Save the session cookies for future use
  try {
    // Try different methods to get cookies from the scraper
    let cookies;
    if (typeof (scraper as any).getCookies === 'function') {
      elizaLogger.log('Using getCookies method to extract session');
      cookies = await (scraper as any).getCookies();
    } else if ((scraper as any).jar) {
      elizaLogger.log('Using tough-cookie jar to extract session');
      // If using tough-cookie jar
      const jar = (scraper as any).jar;
      cookies = jar.getCookieStringSync ? jar.getCookieStringSync('https://twitter.com') : jar.getCookiesSync('https://twitter.com');
    } else if ((scraper as any).session) {
      elizaLogger.log('Using session object to extract session');
      // If session object exists
      cookies = (scraper as any).session;
    } else {
      elizaLogger.warn('No method available to extract cookies from scraper');
      // Still save the scraper in memory even if we can't persist to disk
      return scraper;
    }
    
    if (cookies) {
      elizaLogger.log('Successfully extracted session data, saving to disk');
      saveTwitterSession(cookies);
    } else {
      elizaLogger.warn('No cookies extracted despite method being available');
    }
  } catch (error) {
    elizaLogger.warn('Failed to save session cookies:', error.message);
  }

  // Store the authenticated session
  globalScraper = scraper;
  lastLoginTime = currentTime;
  
  elizaLogger.log('New Twitter session established and saved successfully');
  return scraper;
}

async function postTweet(runtime: IAgentRuntime, content: string): Promise<boolean> {
  try {
    // Try to use existing runtime client first, otherwise use persistent session
    const twitterClient = runtime.clients.twitter?.client?.twitterClient;
    let scraper: Scraper;
    
    if (twitterClient) {
      scraper = twitterClient;
    } else {
      try {
        scraper = await getAuthenticatedScraper(runtime);
      } catch (error) {
        elizaLogger.error('Failed to authenticate with Twitter:', error.message);
        return false;
      }
    }

    // Send the tweet
    elizaLogger.log('Attempting to send tweet:', content);

    try {
      if (content.length > DEFAULT_MAX_TWEET_LENGTH) {
        const noteTweetResult = await scraper.sendNoteTweet(content);
        if (noteTweetResult.errors && noteTweetResult.errors.length > 0) {
          // Note Tweet failed due to authorization. Falling back to standard Tweet.
          return await sendTweet(scraper, content);
        }
        return true;
      }
      return await sendTweet(scraper, content);
    } catch (error) {
      // If we get an authentication error, clear the session for next time
      if (error.message.includes('auth') || error.message.includes('401') || error.message.includes('unauthorized')) {
        elizaLogger.warn('Authentication error detected, clearing session cache');
        clearTwitterSession();
      }
      throw new Error(`Tweet failed: ${error}`);
    }
  } catch (error) {
    // Log the full error details
    elizaLogger.error('Error posting tweet:', {
      message: error.message,
      stack: error.stack,
      name: error.name,
      cause: error.cause
    });
    return false;
  }
}

// Export session management functions for external use
export { clearTwitterSession, getAuthenticatedScraper };

export const postAction: Action = {
  name: 'POST_TWEET',
  similes: ['TWEET', 'POST', 'SEND_TWEET'],
  description: 'Post a tweet to Twitter',
  validate: async (
    runtime: IAgentRuntime,
    // eslint-disable-next-line
    _message: Memory,
    // eslint-disable-next-line
    _state?: State
  ) => {
    const username = runtime.getSetting('TWITTER_USERNAME');
    const password = runtime.getSetting('TWITTER_PASSWORD');
    const email = runtime.getSetting('TWITTER_EMAIL');
    const hasCredentials = !!username && !!password && !!email;
    elizaLogger.log(`Has credentials: ${hasCredentials}`);

    return hasCredentials;
  },
  handler: async (runtime: IAgentRuntime, message: Memory, state?: State): Promise<boolean> => {
    try {
      // Generate tweet content using context
      const tweetContent = await composeTweet(runtime, message, state);

      if (!tweetContent) {
        elizaLogger.error('No content generated for tweet');
        return false;
      }

      elizaLogger.log(`Generated tweet content: ${tweetContent}`);

      // Check for dry run mode - explicitly check for string "true"
      if (process.env.TWITTER_DRY_RUN && process.env.TWITTER_DRY_RUN.toLowerCase() === 'true') {
        elizaLogger.info(`Dry run: would have posted tweet: ${tweetContent}`);
        return true;
      }

      return await postTweet(runtime, tweetContent);
    } catch (error) {
      elizaLogger.error('Error in post action:', error);
      return false;
    }
  },
  examples: [[{ user: '{{user1}}', content: { text: 'You should tweet that' } }, {
    user: '{{agentName}}',
    content: { text: "I'll share this update with my followers right away!", action: 'POST_TWEET' }
  }], [{ user: '{{user1}}', content: { text: 'Post this tweet' } }, {
    user: '{{agentName}}',
    content: { text: "I'll post that as a tweet now.", action: 'POST_TWEET' }
  }], [{ user: '{{user1}}', content: { text: 'Share that on Twitter' } }, {
    user: '{{agentName}}',
    content: { text: "I'll share this message on Twitter.", action: 'POST_TWEET' }
  }], [{ user: '{{user1}}', content: { text: 'Post that on X' } }, {
    user: '{{agentName}}',
    content: { text: "I'll post this message on X right away.", action: 'POST_TWEET' }
  }], [{ user: '{{user1}}', content: { text: 'You should put that on X dot com' } }, {
    user: '{{agentName}}',
    content: { text: "I'll put this message up on X.com now.", action: 'POST_TWEET' }
  }]]
};
