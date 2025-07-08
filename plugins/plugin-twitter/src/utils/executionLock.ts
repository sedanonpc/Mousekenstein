import { elizaLogger } from '@elizaos/core';

// Global execution lock to ensure quote and retweet systems don't run simultaneously
let isTwitterActionInProgress = false;
let currentAction: 'quote' | 'retweet' | null = null;

/**
 * Attempt to acquire the execution lock for a specific action
 */
export async function acquireExecutionLock(action: 'quote' | 'retweet'): Promise<boolean> {
  if (isTwitterActionInProgress) {
    elizaLogger.log(`🔒 ${action} system waiting - ${currentAction} system is currently running`);
    return false;
  }
  
  isTwitterActionInProgress = true;
  currentAction = action;
  elizaLogger.log(`🔓 ${action} system acquired execution lock`);
  return true;
}

/**
 * Release the execution lock
 */
export function releaseExecutionLock(action: 'quote' | 'retweet'): void {
  if (currentAction === action) {
    isTwitterActionInProgress = false;
    currentAction = null;
    elizaLogger.log(`🔓 ${action} system released execution lock`);
  } else {
    elizaLogger.warn(`⚠️ ${action} system tried to release lock but ${currentAction} system owns it`);
  }
}

/**
 * Check if any system is currently executing
 */
export function isExecutionLocked(): boolean {
  return isTwitterActionInProgress;
}

/**
 * Get the currently executing action
 */
export function getCurrentAction(): string | null {
  return currentAction;
}

/**
 * Force release the lock (for error recovery)
 */
export function forceReleaseLock(): void {
  if (isTwitterActionInProgress) {
    elizaLogger.warn(`🚨 Force releasing execution lock (was held by ${currentAction})`);
    isTwitterActionInProgress = false;
    currentAction = null;
  }
} 