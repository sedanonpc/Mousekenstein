import { elizaLogger } from '@elizaos/core';
import * as fs from 'fs';
import * as path from 'path';

// File path for persistent cache
const CACHE_FILE = path.join(process.cwd(), 'processed_tweets.json');

// In-memory cache for quick access
let processedTweetsCache = new Set<string>();

// Structure for persistent storage
interface ProcessedTweetRecord {
  id: string;
  action: 'quote' | 'retweet';
  timestamp: number;
  url?: string;
}

/**
 * Load processed tweets from disk on startup
 */
function loadCacheFromDisk(): void {
  try {
    elizaLogger.log(`📂 LOADING CACHE: Checking for cache file at ${CACHE_FILE}`);
    
    if (fs.existsSync(CACHE_FILE)) {
      elizaLogger.log(`📂 CACHE FILE FOUND: Reading cache file...`);
      const data = fs.readFileSync(CACHE_FILE, 'utf8');
      elizaLogger.log(`📂 CACHE DATA LENGTH: ${data.length} characters`);
      
      const records: ProcessedTweetRecord[] = JSON.parse(data);
      elizaLogger.log(`📂 PARSED RECORDS: ${records.length} total records found`);
      
      // Log some sample records for debugging
      const sampleRecords = records.slice(0, 3);
      elizaLogger.log(`📂 SAMPLE RECORDS:`);
      sampleRecords.forEach((record, index) => {
        elizaLogger.log(`  ${index + 1}. ID: "${record.id}" | Action: ${record.action} | URL: ${record.url}`);
      });
      
      // Clean old records (older than 7 days)
      const oneWeekAgo = Date.now() - (7 * 24 * 60 * 60 * 1000);
      const validRecords = records.filter(record => record.timestamp > oneWeekAgo);
      
      processedTweetsCache = new Set(validRecords.map(record => record.id));
      
      elizaLogger.log(`📂 LOADED CACHE: ${processedTweetsCache.size} processed tweets from cache (cleaned ${records.length - validRecords.length} old entries)`);
      elizaLogger.log(`📂 CACHE IDS: [${Array.from(processedTweetsCache).slice(0, 5).map(id => `"${id}"`).join(', ')}...]`);
      
      // Save cleaned data back
      if (validRecords.length !== records.length) {
        saveCacheToDisk(validRecords);
      }
    } else {
      elizaLogger.log(`📂 NO CACHE FILE: No existing tweet cache found at ${CACHE_FILE}, starting fresh`);
    }
  } catch (error) {
    elizaLogger.error('❌ Error loading tweet cache:', error);
    processedTweetsCache = new Set<string>();
  }
}

/**
 * Save processed tweets to disk
 */
function saveCacheToDisk(records?: ProcessedTweetRecord[]): void {
  try {
    if (!records) {
      // If no records provided, read existing file and update
      let existingRecords: ProcessedTweetRecord[] = [];
      if (fs.existsSync(CACHE_FILE)) {
        const data = fs.readFileSync(CACHE_FILE, 'utf8');
        existingRecords = JSON.parse(data);
      }
      records = existingRecords;
    }
    
    fs.writeFileSync(CACHE_FILE, JSON.stringify(records, null, 2));
    elizaLogger.log(`💾 Saved ${records.length} processed tweets to cache`);
  } catch (error) {
    elizaLogger.error('❌ Error saving tweet cache:', error);
  }
}

/**
 * Add a new processed tweet record
 */
function addToCache(tweetId: string, action: 'quote' | 'retweet', url?: string): void {
  try {
    // Add to memory cache
    processedTweetsCache.add(tweetId);
    
    // Load existing records
    let records: ProcessedTweetRecord[] = [];
    if (fs.existsSync(CACHE_FILE)) {
      const data = fs.readFileSync(CACHE_FILE, 'utf8');
      records = JSON.parse(data);
    }
    
    // Add new record
    records.push({
      id: tweetId,
      action,
      timestamp: Date.now(),
      url
    });
    
    // Save back to disk
    saveCacheToDisk(records);
  } catch (error) {
    elizaLogger.error('❌ Error adding to tweet cache:', error);
  }
}

// Initialize cache on module load
loadCacheFromDisk();

/**
 * Normalize tweet ID to string format
 */
function normalizeTweetId(tweetId: any): string {
  // Convert to string and remove any extra characters
  const normalized = String(tweetId).trim();
  elizaLogger.log(`🔧 ID NORMALIZE: ${tweetId} (${typeof tweetId}) -> "${normalized}"`);
  return normalized;
}

/**
 * Check if a tweet has already been processed by either quote or retweet system
 */
export function isAlreadyProcessed(tweetId: any): boolean {
  const normalizedId = normalizeTweetId(tweetId);
  
  // Debug: Log what we're checking and what's in cache
  elizaLogger.log(`🔍 CACHE CHECK: Looking for tweet ID "${normalizedId}" (original: ${tweetId}, type: ${typeof tweetId})`);
  elizaLogger.log(`🔍 CACHE SIZE: ${processedTweetsCache.size} tweets in memory cache`);
  
  // Show some examples of what's in the cache
  const cacheArray = Array.from(processedTweetsCache);
  const first5 = cacheArray.slice(0, 5);
  elizaLogger.log(`🔍 CACHE SAMPLE: [${first5.map(id => `"${id}"`).join(', ')}]`);
  
  // Check both original and normalized forms
  const isProcessedOriginal = processedTweetsCache.has(String(tweetId));
  const isProcessedNormalized = processedTweetsCache.has(normalizedId);
  const isProcessed = isProcessedOriginal || isProcessedNormalized;
  
  elizaLogger.log(`🔍 CACHE RESULT: Tweet ${normalizedId} ${isProcessed ? 'FOUND (skipping)' : 'NOT FOUND (proceeding)'}`);
  elizaLogger.log(`🔍 CHECK DETAILS: original="${String(tweetId)}" found=${isProcessedOriginal}, normalized="${normalizedId}" found=${isProcessedNormalized}`);
  
  return isProcessed;
}

/**
 * Mark a tweet as processed by either quote or retweet system
 */
export function markAsProcessed(tweetId: any, action: 'quote' | 'retweet', url?: string): void {
  const normalizedId = normalizeTweetId(tweetId);
  
  if (processedTweetsCache.has(normalizedId)) {
    elizaLogger.warn(`⚠️ Tweet ${normalizedId} already marked as processed, but marking again (${action})`);
    return;
  }
  
  addToCache(normalizedId, action, url);
  elizaLogger.log(`🔒 Tweet ${normalizedId} marked as processed (${action}) and saved to persistent cache`);
}

/**
 * Get the size of the processed tweets cache
 */
export function getProcessedCount(): number {
  return processedTweetsCache.size;
}

/**
 * Clear the processed tweets cache (useful for testing)
 */
export function clearProcessedCache(): void {
  processedTweetsCache.clear();
  if (fs.existsSync(CACHE_FILE)) {
    fs.unlinkSync(CACHE_FILE);
  }
  elizaLogger.log('🗑️ Processed tweets cache cleared (memory and disk)');
}

/**
 * Get recent processed tweets for debugging
 */
export function getRecentProcessedTweets(limit: number = 10): ProcessedTweetRecord[] {
  try {
    if (!fs.existsSync(CACHE_FILE)) return [];
    
    const data = fs.readFileSync(CACHE_FILE, 'utf8');
    const records: ProcessedTweetRecord[] = JSON.parse(data);
    
    return records
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, limit);
  } catch (error) {
    elizaLogger.error('❌ Error getting recent processed tweets:', error);
    return [];
  }
} 