#!/bin/bash

# Mousekenstein Vercel Deployment Script

echo "🚀 Mousekenstein Vercel Deployment Script"
echo "========================================"

# Check if Vercel CLI is installed
if ! command -v vercel &> /dev/null; then
    echo "❌ Vercel CLI is not installed. Installing..."
    npm install -g vercel
fi

# Check if user is logged in to Vercel
if ! vercel whoami &> /dev/null; then
    echo "🔐 Please log in to Vercel:"
    vercel login
fi

echo "📦 Installing dependencies..."
pnpm install

echo "🔧 Building project..."
pnpm run vercel-build

echo "🚀 Deploying to Vercel..."
vercel --prod

echo "✅ Deployment complete!"
echo ""
echo "📋 Next steps:"
echo "1. Set up environment variables in Vercel dashboard"
echo "2. Test your endpoints"
echo "3. Check the deployment guide in DEPLOYMENT.md"
echo ""
echo "🔗 Your agent will be available at: https://your-project.vercel.app/api/agent"
