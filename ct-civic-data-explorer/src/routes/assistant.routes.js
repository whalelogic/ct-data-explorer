/** The data assistant for published datasets and the signed-in owner's private uploads. */
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { guestAiLimit } from '../middleware/guest-ai-limit.js';
import { validate } from '../middleware/validate.js';
import { askAssistant } from '../services/ai/assistant.js';

const MAX_TURNS = 30;
const MAX_TURN_LENGTH = 4000;

// Each message can run several model calls, so the limit is per person and generous but firm.
const assistantLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 40,
  skip: (request) => !request.user,
  keyGenerator: (request) => `user:${request.user.id}`,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'You’ve sent a lot of questions in a short time. Wait a few minutes and try again.' },
});

const turn = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(MAX_TURN_LENGTH, `Keep each message under ${MAX_TURN_LENGTH} characters`),
});

const chatSchema = z.object({
  messages: z.array(turn).min(1).max(MAX_TURNS, 'This conversation is long. Start a new one to keep going.')
    .refine((messages) => messages[0].role === 'user' && messages.at(-1).role === 'user', 'The conversation must start and end with your message'),
  // What the person is looking at. Only short, typed facts are accepted; nothing here is trusted as an instruction.
  context: z.object({
    page: z.enum(['chat', 'dashboard', 'builder', 'dataset', 'reports', 'report', 'admin', 'other']).optional(),
    datasetId: z.number().int().positive().optional(),
    datasetIds: z.array(z.number().int().positive()).max(8).optional(),
    requiresZdr: z.boolean().optional(),
    includePrivate: z.boolean().optional(),
  }).default({}),
});

export const assistantRouter = Router();

assistantRouter.post('/', guestAiLimit, assistantLimiter, validate(chatSchema), async (request, response) => {
  const { messages, context } = request.valid.body;
  // A continuation can contain private text from an earlier answer, even without a dataset ID.
  const requiresZdr = context.requiresZdr || context.includePrivate || (messages.length > 1 && request.session.assistantUsedZdr);
  const answer = await askAssistant(messages, { ...context, requiresZdr }, request.user);
  if (answer.requiresZdr) request.session.assistantUsedZdr = true;
  response.json(answer);
});
