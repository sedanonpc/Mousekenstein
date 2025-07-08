import { z } from 'zod';

export interface TweetContent {
  text: string;
}

export interface MentionData {
  tweetId: string;
  author: string;
  text: string;
  url: string;
  timestamp: string;
}

export interface ReplyContent {
  text: string;
}

export interface QuoteData {
  originalTweet: {
    id: string;
    text: string;
    author: string;
    authorHandle: string;
    likes: number;
    retweets: number;
    replies: number;
    engagement_score: number;
    url: string;
    created_at: string;
  };
  detectedTopics: string[];
}

export interface QuoteContent {
  text: string;
}

export const TweetSchema = z.object({ text: z.string().describe('The text of the tweet') });

export const ReplySchema = z.object({ 
  text: z.string().describe('The text of the reply') 
});

export const QuoteSchema = z.object({
  text: z.string().max(180, "Quote tweet must be under 180 characters"),
});

export function isQuoteContent(obj: any): obj is QuoteContent {
  return obj && typeof obj.text === 'string' && obj.text.length <= 180;
}

export const isTweetContent = (obj: unknown): obj is TweetContent => {
  return TweetSchema.safeParse(obj).success;
};

export const isReplyContent = (obj: unknown): obj is ReplyContent => {
  return ReplySchema.safeParse(obj).success;
};
