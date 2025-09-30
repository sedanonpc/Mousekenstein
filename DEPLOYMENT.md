# Mousekenstein Vercel Deployment Guide

This guide will help you deploy your Mousekenstein AI agent to Vercel as a serverless application.

## Prerequisites

1. **Vercel Account**: Sign up at [vercel.com](https://vercel.com)
2. **GitHub/GitLab/Bitbucket**: Your code should be in a Git repository
3. **API Keys**: Gather all necessary API keys for your AI services

## Quick Deployment

### Option 1: Deploy via Vercel CLI

1. **Install Vercel CLI**:
   ```bash
   npm i -g vercel
   ```

2. **Login to Vercel**:
   ```bash
   vercel login
   ```

3. **Deploy**:
   ```bash
   vercel --prod
   ```

### Option 2: Deploy via Vercel Dashboard

1. **Connect Repository**:
   - Go to [vercel.com/dashboard](https://vercel.com/dashboard)
   - Click "New Project"
   - Import your Git repository

2. **Configure Build Settings**:
   - Framework Preset: `Other`
   - Build Command: `tsc`
   - Output Directory: `api`
   - Install Command: `pnpm install`

## Environment Variables Setup

Before deploying, you must configure environment variables in Vercel:

### 1. Via Vercel CLI
```bash
vercel env add OPENAI_API_KEY
vercel env add TWITTER_USERNAME
# ... add all required variables
```

### 2. Via Vercel Dashboard
1. Go to your project settings
2. Navigate to "Environment Variables"
3. Add each variable from the list below

### Required Environment Variables

```bash
# AI Model Provider
OPENAI_API_KEY=sk-...
OPENROUTER_API_KEY=sk-...

# Twitter/X (if using Twitter plugin)
TWITTER_USERNAME=your_username
TWITTER_PASSWORD=your_password
TWITTER_EMAIL=your_email

# Discord (if using Discord client)
DISCORD_APPLICATION_ID=your_app_id
DISCORD_API_TOKEN=your_bot_token

# Solana (if using Solana plugin)
WALLET_PUBLIC_KEY=your_public_key
WALLET_PRIVATE_KEY=your_private_key

# Character Configuration
CHARACTER_NAME=Mousekenstein
MODEL_PROVIDER=openai

# Additional APIs (if using)
TAVILY_API_KEY=your_tavily_key
STARGAZE_API_KEY=your_stargaze_key
```

## Project Structure

Your deployed project will have this structure:

```
/
├── api/
│   └── agent.ts          # Main serverless function
├── characters/           # Character definitions
├── plugins/             # Custom plugins
├── src/                 # Source code
├── vercel.json          # Vercel configuration
└── package.json         # Dependencies
```

## API Endpoints

Once deployed, your agent will be available at:

- **Health Check**: `GET https://your-project.vercel.app/api/agent/health`
- **Send Message**: `POST https://your-project.vercel.app/api/agent/{agentId}/message`
- **Main API**: `GET https://your-project.vercel.app/api/agent`

### Example Usage

```bash
# Health check
curl https://your-project.vercel.app/api/agent/health

# Send a message
curl -X POST https://your-project.vercel.app/api/agent/Mousekenstein/message \
  -H "Content-Type: application/json" \
  -d '{
    "text": "Hello, how are you?",
    "userId": "user123",
    "userName": "John Doe"
  }'
```

## Troubleshooting

### Common Issues

1. **Build Failures**:
   - Check that all dependencies are in `package.json`
   - Ensure TypeScript compilation succeeds locally
   - Verify Node.js version compatibility (requires Node 22+)

2. **Runtime Errors**:
   - Check environment variables are set correctly
   - Review Vercel function logs in the dashboard
   - Ensure API keys are valid and have proper permissions

3. **Memory Issues**:
   - The configuration includes 1GB memory limit
   - Consider optimizing character plugins if hitting limits
   - Monitor function execution time (30s limit)

### Debugging

1. **Local Testing**:
   ```bash
   pnpm install
   pnpm run dev
   ```

2. **Check Logs**:
   - Go to Vercel dashboard → Functions tab
   - View real-time logs during deployment

3. **Test Endpoints**:
   ```bash
   # Test health endpoint
   curl https://your-project.vercel.app/api/agent/health
   ```

## Customization

### Adding New Plugins

1. Add plugin files to `plugins/` directory
2. Update `api/agent.ts` to import and initialize your plugin
3. Add required environment variables
4. Redeploy

### Modifying Character

1. Edit character files in `characters/` directory
2. Update `src/character.ts` if needed
3. Redeploy to apply changes

### Custom Endpoints

Add new files to `api/` directory:
```typescript
// api/custom.ts
import { VercelRequest, VercelResponse } from '@vercel/node';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Your custom logic here
  res.json({ message: 'Custom endpoint' });
}
```

## Performance Optimization

1. **Cold Starts**: Agent initialization is cached between requests
2. **Memory**: Configured for 1GB to handle AI model operations
3. **Timeout**: 30-second limit for processing complex requests
4. **Database**: Uses temporary SQLite for session storage

## Security Considerations

1. **API Keys**: Never commit to repository, use Vercel environment variables
2. **CORS**: Configured to allow cross-origin requests
3. **Rate Limiting**: Consider implementing rate limiting for production use
4. **Input Validation**: Validate all user inputs in your endpoints

## Monitoring

1. **Vercel Analytics**: Monitor function performance and errors
2. **Logs**: Check function logs for debugging
3. **Metrics**: Track API usage and response times

## Support

- **Vercel Docs**: [vercel.com/docs](https://vercel.com/docs)
- **ElizaOS Docs**: Check the ElizaOS documentation for agent configuration
- **Issues**: Create issues in your repository for project-specific problems

---

Your Mousekenstein agent is now ready for serverless deployment! 🚀
