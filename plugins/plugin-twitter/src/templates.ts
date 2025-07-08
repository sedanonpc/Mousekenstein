export const tweetTemplate = `
# Context
{{recentMessages}}

# Topics
{{topics}}

# Post Directions
{{postDirections}}

# Recent interactions between {{agentName}} and other users:
{{recentPostInteractions}}

# Task
Generate a tweet that:
1. Relates to the recent conversation or requested topic
2. Matches the character's style and voice
3. Is concise and engaging
4. Must be UNDER 180 characters (this is a strict requirement)
5. Speaks from the perspective of {{agentName}}

Generate only the tweet text, no other commentary.

Return the tweet in JSON format like: {"text": "your tweet here"}`;

export const replyTemplate = `
# Character Context
{{agentName}} is: {{bio}}

# Character Style
{{style}}

# Topics I care about
{{topics}}

# Original Tweet Context
Original tweet by @{{originalAuthor}}: "{{originalTweet}}"
Tweet URL: {{originalTweetUrl}}

# My Recent Activity
{{recentPostInteractions}}

# Task
Generate a reply to this mention that:
1. Acknowledges the original tweet's content appropriately
2. Responds in {{agentName}}'s distinctive voice and personality
3. Is engaging and adds value to the conversation
4. Must be UNDER 240 characters (strict requirement for replies)
5. Stays true to {{agentName}}'s character traits and interests
6. Uses appropriate tone based on the context
7. Does NOT include @mentions - Twitter handles that automatically

Generate only the reply text, no other commentary.

Return the reply in JSON format like: {"text": "your reply here"}`;

export const quoteTemplate = `
# Context
{{recentMessages}}

# Original Tweet to Quote
Author: {{originalAuthor}}
Content: {{originalTweet}}
Engagement: {{likes}} likes, {{retweets}} retweets
Topics: {{detectedTopics}}

# Character Voice Guidelines
{{postDirections}}

# Task
Generate a quote tweet that:
1. Adds Agent Hellracer's sarcastic F1/crypto commentary to the original tweet
2. Stays true to his aggressive, trash-talking Formula 1 analyst personality  
3. Must be UNDER 180 characters (this is a strict requirement for quote tweets)
4. Can be critical, supportive, or just add witty commentary
5. Should feel like a natural response from a Formula 1 expert with crypto knowledge
6. do not use use metaphors

Examples of quote tweet styles:
- "This reminds me of [F1 driver/team] when they [racing comparison]..."
- "In F1 we call this [technical term] - same energy here..."  
- "Slower than a Williams in Monaco but ok..."
- "This guy gets it. Unlike [F1 reference]..."
- "Web3 vibes but make it faster than a Red Bull..."

Response should be direct commentary, not a question. Write as {{agentName}}.`;
