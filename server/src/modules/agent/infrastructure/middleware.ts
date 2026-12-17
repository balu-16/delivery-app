import { countTokensApproximately, createMiddleware, trimMessages } from 'langchain';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import { isCommand } from '@langchain/langgraph';

const tokenCounter = (messages: BaseMessage[]): number => countTokensApproximately(messages);

/** Token-bounded history for every model call. The window starts at the newest customer
 * message, so tool-call chains inside the window stay complete; operator system notes are
 * carried as a suffix of the system message rather than graph state, so trimming cannot
 * drop them. */
export function historyTrimming(maxTokens: number, notes: readonly string[]) {
  const suffix = notes.length
    ? `\n<recent_notes>\n${notes.map((note) => `- ${note}`).join('\n')}\n</recent_notes>`
    : '';
  return createMiddleware({
    name: 'history-trimming',
    wrapModelCall: async (request, handler) => {
      const bounded = await trimMessages(request.messages, {
        maxTokens,
        tokenCounter,
        strategy: 'last',
        startOn: 'human',
      });
      return handler({
        ...request,
        messages: bounded,
        systemMessage: request.systemMessage.concat(suffix),
      });
    },
  });
}

/**
 * Primary→fallback model retry at the agent-middleware layer: on any
 * non-abort error from the primary model call, re-run the same call with
 * the (already tool-bound) fallback model through the same handler, so
 * the result shape matches a normal successful turn. Replaces
 * langchain's modelFallbackMiddleware, whose handler returned plain
 * objects ("expected AIMessage or Command, got object") on some
 * tool-call turns, surfacing as AGENT_UNAVAILABLE.
 */
export function modelFallback(fallbackModel: unknown) {
  return createMiddleware({
    name: 'model-fallback',
    wrapModelCall: async (request, handler) => {
      const aborted = () =>
        (request as { runtime?: { signal?: AbortSignal } }).runtime?.signal?.aborted;
      let result: Awaited<ReturnType<typeof handler>>;
      try {
        result = await handler(request);
      } catch (error) {
        if (aborted()) throw error;
        return handler({
          ...request,
          model: fallbackModel as typeof request.model,
        });
      }
      // Some provider responses come back as plain objects instead of an
      // AIMessage (surfacing as "expected AIMessage or Command, got
      // object" from wrapModelCall validation). Treat that shape as a
      // primary failure and retry the same call on the fallback model.
      if (AIMessage.isInstance(result) || isCommand(result)) return result;
      if (aborted()) return result;
      return handler({
        ...request,
        model: fallbackModel as typeof request.model,
      });
    },
  });
}
