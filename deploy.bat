@echo off
echo 🚀 Mousekenstein Vercel Deployment Script
echo ========================================

REM Check if Vercel CLI is installed
vercel --version >nul 2>&1
if errorlevel 1 (
    echo ❌ Vercel CLI is not installed. Installing...
    npm install -g vercel
)

REM Check if user is logged in to Vercel
vercel whoami >nul 2>&1
if errorlevel 1 (
    echo 🔐 Please log in to Vercel:
    vercel login
)

echo 📦 Installing dependencies...
pnpm install

echo 🔧 Building project...
pnpm run vercel-build

echo 🚀 Deploying to Vercel...
vercel --prod

echo ✅ Deployment complete!
echo.
echo 📋 Next steps:
echo 1. Set up environment variables in Vercel dashboard
echo 2. Test your endpoints
echo 3. Check the deployment guide in DEPLOYMENT.md
echo.
echo 🔗 Your agent will be available at: https://your-project.vercel.app/api/agent

pause
