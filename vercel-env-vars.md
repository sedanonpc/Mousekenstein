# Environment Variables for Vercel Deployment

You need to configure the following environment variables in your Vercel project settings:

## Required Environment Variables

### API Keys
- `OPENAI_API_KEY` - Your OpenAI API key
- `OPENROUTER_API_KEY` - Your OpenRouter API key (if using OpenRouter)

### Twitter/X Credentials (if using Twitter plugin)
- `TWITTER_USERNAME` - Your Twitter username
- `TWITTER_PASSWORD` - Your Twitter password
- `TWITTER_EMAIL` - Your Twitter email

### Discord Credentials (if using Discord client)
- `DISCORD_APPLICATION_ID` - Your Discord application ID
- `DISCORD_API_TOKEN` - Your Discord API token

### Solana Wallet (if using Solana plugin)
- `WALLET_PUBLIC_KEY` - Your Solana wallet public key
- `WALLET_PRIVATE_KEY` - Your Solana wallet private key

### Server Configuration
- `SERVER_PORT` - Server port (default: 3000)
- `MODEL_PROVIDER` - Model provider (openai, openrouter, etc.)

### Character Configuration
- `CHARACTER_NAME` - Your AI character name
- `CHARACTER_DESCRIPTION` - Your AI character description

### Additional API Keys
- `TAVILY_API_KEY` - Tavily search API key (if using search)
- `STARGAZE_API_KEY` - Stargaze API key (if using Stargaze plugin)

## How to Set Environment Variables in Vercel

1. Go to your Vercel dashboard
2. Select your project
3. Go to Settings → Environment Variables
4. Add each variable with its value
5. Make sure to set them for Production, Preview, and Development environments as needed

## Security Notes

- Never commit actual API keys to your repository
- Use Vercel's environment variable system for all sensitive data
- Consider using different API keys for development and production
