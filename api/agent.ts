import { VercelRequest, VercelResponse } from '@vercel/node';
import { AgentRuntime, type Character, elizaLogger, stringToUuid } from '@elizaos/core';
import { bootstrapPlugin } from '@elizaos/plugin-bootstrap';
import { createNodePlugin } from '@elizaos/plugin-node';
import { solanaPlugin } from '@elizaos/plugin-solana';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { initializeDbCache } from '../src/cache/index.js';
import { character } from '../src/character.js';
import { initializeClients } from '../src/clients/index.js';
import { getTokenForProvider } from '../src/config/index.js';
import { initializeDatabase } from '../src/database/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Global agent instance (cached between requests in serverless environment)
let globalAgent: AgentRuntime | null = null;

async function initializeAgent(): Promise<AgentRuntime> {
  if (globalAgent) {
    return globalAgent;
  }

  try {
    const characterData = character;
    characterData.id ??= stringToUuid(characterData.name);
    characterData.username ??= characterData.name;

    const token = getTokenForProvider(characterData.modelProvider, characterData);
    
    // Use /tmp directory for Vercel serverless environment
    const dataDir = '/tmp/data';
    
    // Create data directory if it doesn't exist
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    const db = initializeDatabase(dataDir);
    await db.init();

    const cache = initializeDbCache(characterData, db);
    const nodePlugin = createNodePlugin();

    const runtime = new AgentRuntime({
      databaseAdapter: db,
      token,
      modelProvider: characterData.modelProvider,
      evaluators: [],
      character: characterData,
      plugins: [
        bootstrapPlugin,
        nodePlugin,
        characterData.settings?.secrets?.WALLET_PUBLIC_KEY ? solanaPlugin : null,
        ...(characterData.plugins || [])
      ].filter(Boolean),
      providers: [],
      actions: [],
      services: [],
      managers: [],
      cacheManager: cache
    });

    await runtime.initialize();
    runtime.clients = await initializeClients(characterData, runtime);

    // Initialize Twitter plugin quote monitoring if Twitter plugin is loaded
    if (characterData.plugins?.some(plugin => plugin.name === 'twitter')) {
      try {
        const { initializeQuoteMonitoring } = await import('../plugins/plugin-twitter/src/index.js');
        initializeQuoteMonitoring(runtime);
        elizaLogger.log('✅ Twitter quote monitoring initialized');
      } catch (error) {
        elizaLogger.error('Failed to initialize Twitter quote monitoring:', error);
      }
    }

    // Cache the instance
    globalAgent = runtime;

    return runtime;
  } catch (error) {
    elizaLogger.error('Error initializing agent:', error);
    throw error;
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Set CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  // Handle preflight requests
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    const agent = await initializeAgent();
    
    // Extract path from request
    const requestPath = req.url?.replace('/api/agent', '') || '';
    
    // Route to appropriate handler
    if (requestPath.startsWith('/health')) {
      return res.status(200).json({ 
        status: 'healthy', 
        agentId: agent.agentId,
        character: agent.character.name,
        timestamp: new Date().toISOString()
      });
    }

    // Handle message endpoint: /{agentId}/message
    if (requestPath.match(/^\/[^\/]+\/message$/)) {
      const { text, userId = 'user', userName = 'User' } = req.body;

      if (!text) {
        return res.status(400).json({ error: 'Message text is required' });
      }

      try {
        // Process message directly with the agent
        const response = await agent.processMessage({
          text,
          userId,
          userName,
          agentId: agent.agentId
        });

        return res.status(200).json(response);
      } catch (error) {
        elizaLogger.error('Error processing message:', error);
        return res.status(500).json({ error: 'Failed to process message' });
      }
    }

    // Default response
    return res.status(200).json({
      message: 'Mousekenstein Agent API',
      agentId: agent.agentId,
      character: agent.character.name,
      endpoints: {
        health: '/api/agent/health',
        message: '/api/agent/{agentId}/message'
      },
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    elizaLogger.error('Handler error:', error);
    return res.status(500).json({ 
      error: 'Internal server error',
      message: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}
